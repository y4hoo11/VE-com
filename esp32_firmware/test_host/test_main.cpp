// =====================================================================
//  PC 上で動かすファームウェアのロジックテスト（実機不要）
//    bash test_host/run.sh
//  テスト内容: チェックサム付き行の読み取り / パラメータ / ESC の2度押し後退 / 加速の制限
// =====================================================================
#include <assert.h>

#include <map>

#include "../src/config.h"
#include "../src/drive.h"
#include "../src/params.h"
#include "../src/protocol.h"
#include "Arduino.h"
#include "Wire.h"

uint32_t g_millis = 0;
SerialStub Serial;
TwoWire Wire;
std::map<std::string, int32_t> g_nvs;
int g_pwm_us[16];

static int fails = 0;
#define CHECK(cond)                                                     \
  do {                                                                  \
    if (!(cond)) {                                                      \
      printf("  NG  %s:%d  %s\n", __FILE__, __LINE__, #cond);           \
      fails++;                                                          \
    }                                                                   \
  } while (0)

static bool feedLine(LineReader& r, const char* s) {
  bool got = false;
  for (const char* p = s; *p; p++) got = r.feed(*p) || got;
  return got;
}

static void testProtocol() {
  printf("[protocol]\n");
  LineReader r;
  CHECK(feedLine(r, "$D,15,250,-300*45\n"));
  CHECK(strcmp(r.body(), "D,15,250,-300") == 0);
  CHECK(!feedLine(r, "$D,15,250,-300*46\n"));  // チェックサム違い
  CHECK(feedLine(r, "garbage$S*53\r\n"));      // 前にゴミがあっても読める
  CHECK(strcmp(r.body(), "S") == 0);
  char buf[] = "P,max_thr,500";
  char* f[6];
  int n = splitFields(buf, f, 6);
  CHECK(n == 3 && strcmp(f[1], "max_thr") == 0 && atoi(f[2]) == 500);
  Serial.out.clear();
  sendLine("A,BOOT,1.0.0");
  CHECK(Serial.out == "$A,BOOT,1.0.0*" + std::string(Serial.out.substr(14, 2)) + "\n");
  char cs[3];
  snprintf(cs, 3, "%02X", xorChecksum("A,BOOT,1.0.0", 12));
  CHECK(Serial.out.substr(14, 2) == cs);
}

static void testParams() {
  printf("[params]\n");
  CHECK(paramsSet("max_thr", 450) && P.max_thr == 450);
  CHECK(paramsSet("max_thr", 5000) && P.max_thr == 1000);  // 範囲制限
  CHECK(!paramsSet("no_such_param", 1));
  paramsSet("max_thr", 600);
  paramsSave();
  P.max_thr = 1;
  paramsLoad();
  CHECK(P.max_thr == 600);
}

// 指定時間 update を回す（10ms 刻み）
static void run(Drive& d, int ms, int steer, int thr) {
  for (int t = 0; t < ms; t += 10) {
    g_millis += 10;
    d.update(g_millis, steer, thr);
  }
}

static void testTicks() {
  printf("[ticks]\n");
  // 27MHz・分周比 131 → 1 カウント = 4.889us
  CHECK(pcaUsToTicks(1500, 27000000, 131) == 307);
  CHECK(pcaUsToTicks(1000, 27000000, 131) == 205);
  CHECK(pcaUsToTicks(2000, 27000000, 131) == 409);
  CHECK(pcaUsToTicks(100000, 27000000, 131) == 4095);  // はみ出さない
}

static int escPm(int us) {  // ESC のパルス幅から、後退側（ブレーキ）の強さ（‰）に戻す
  return (int)((1500 - us - P.esc_deadband_us) * 1000L / (P.esc_rev_us - P.esc_deadband_us));
}

// 止まる直前に速く走っていたほど、ブレーキを強く・長くする（brake_max_pm・brake_max_ms・brake_full_thr）
static void testStopBrakeBySpeed() {
  printf("[stop brake by speed]\n");
  struct Case { int thr; int pm; uint32_t ms; };
  // 初期値: stop_brake_pm 600・stop_brake_ms 700・brake_max_pm 1000・brake_max_ms 1500・brake_full_thr 200
  const Case cases[] = {{80, 600, 700}, {100, 600, 700}, {150, 800, 1100}, {200, 1000, 1500}};
  for (const Case& c : cases) {
    P = Params();
    P.max_thr = 200;
    Drive d;
    d.begin();
    run(d, 500, 0, c.thr);
    run(d, 20, 0, 0);                                   // 止まれ
    const int pm = escPm(g_pwm_us[P.ch_esc]);
    CHECK(pm >= c.pm - 2 && pm <= c.pm + 2);
    run(d, c.ms - 60, 0, 0);
    CHECK(g_pwm_us[P.ch_esc] < 1500);                   // まだブレーキ中
    run(d, 80, 0, 0);
    CHECK(g_pwm_us[P.ch_esc] == 1500);                  // 時間が過ぎたら中立
  }
  // ゆっくりのときは今まで通り（保存してある 600・700 のまま）
  P = Params();
  P.max_thr = 200;
  P.brake_max_pm = 600;   // 最大を下げれば、速くても強くならない
  P.brake_max_ms = 700;
  Drive d;
  d.begin();
  run(d, 500, 0, 200);
  run(d, 20, 0, 0);
  CHECK(escPm(g_pwm_us[P.ch_esc]) <= 602);
}

static void testStopBrake() {
  printf("[stop brake]\n");
  P = Params();
  P.max_thr = 200;
  P.stop_brake_pm = 400;  // max_thr（200）とは別に 400
  P.stop_brake_ms = 300;
  P.brake_max_pm = 0;     // 速さで変えるのは testStopBrakeBySpeed で確かめる
  P.brake_max_ms = 0;
  Drive d;
  d.begin();
  run(d, 500, 0, 200);
  CHECK(g_pwm_us[P.ch_esc] > 1500);  // 前進
  run(d, 20, 0, 0);                   // 止まれ
  CHECK(g_pwm_us[P.ch_esc] < 1500);  // ブレーキ（後退側）
  CHECK(d.appliedThr() == 0);
  CHECK(g_pwm_us[P.ch_esc] == 1500 - (P.esc_deadband_us + 400 * (P.esc_rev_us - P.esc_deadband_us) / 1000));  // 400‰
  run(d, 300, 0, 0);
  CHECK(g_pwm_us[P.ch_esc] == 1500);  // 時間が過ぎたら中立
  run(d, 500, 0, 0);
  CHECK(g_pwm_us[P.ch_esc] == 1500);  // もう一度ブレーキにはならない
  // ブレーキ中に走れが来たらすぐ前進
  run(d, 500, 0, 200);
  run(d, 50, 0, 0);
  run(d, 50, 0, 200);
  CHECK(g_pwm_us[P.ch_esc] > 1500);
  // 後退中に止まれ → ブレーキの信号（前進側）は出さない
  run(d, 50, 0, 0);
  run(d, 400, 0, 0);
  run(d, 800, 0, -200);
  CHECK(d.reversing());
  run(d, 20, 0, 0);
  CHECK(g_pwm_us[P.ch_esc] == 1500);
  // 800 より強くはならない
  P.stop_brake_pm = 1000;
  run(d, 500, 0, 200);
  run(d, 20, 0, 0);
  CHECK(g_pwm_us[P.ch_esc] == 1500 - (P.esc_deadband_us + 800 * (P.esc_rev_us - P.esc_deadband_us) / 1000));
  run(d, 400, 0, 0);
  // 0 にすると使わない
  P.stop_brake_ms = 0;
  run(d, 500, 0, 200);
  run(d, 20, 0, 0);
  CHECK(g_pwm_us[P.ch_esc] == 1500);
}

// 実機の値で、スロットル（‰）→ ESC のパルス幅（2026-12-18 から）。
//   ラズパイ側の同じ計算（agv_main/esc_pulse.py）のテスト test/test_esc_pulse.py の PULSE_TABLE と同じ表。
//   片方を変えたら、もう片方も合わせる
static void testPulseTable() {
  printf("[pulse table]\n");
  struct Case { int thr; int us; };
  // thr_invert 1 なので、車の前進（+）は esc_rev_us（1500 より小さい）、車の後退（-）は esc_fwd_us（1500 より大きい）
  const Case cases[] = {{93, 1418}, {-87, 1566}, {200, 1368}, {300, 1368}, {-300, 1602}, {1, 1460}};
  for (const Case& c : cases) {
    P = Params();
    P.thr_invert = 1;
    P.max_thr = 200;
    P.esc_deadband_us = 40;
    P.esc_fwd_us = 350;
    P.esc_rev_us = 500;
    P.esc_neutral_us = 1500;
    Drive d;
    d.begin();
    run(d, 1000, 0, c.thr);  // 後退は ブレーキ → ニュートラル → 後退 のあと
    if (g_pwm_us[P.ch_esc] != c.us) printf("  thr %d: %d us（期待 %d us）\n", c.thr, g_pwm_us[P.ch_esc], c.us);
    CHECK(g_pwm_us[P.ch_esc] == c.us);
  }
}

static void testDrive() {
  printf("[drive]\n");
  P = Params();
  P.max_thr = 1000;
  P.stop_brake_ms = 0;  // 止まるときのブレーキは testStopBrake で確かめる
  Drive d;
  d.begin();
  CHECK(g_pwm_us[PCA_CH_ESC] == 1500 && g_pwm_us[PCA_CH_STEER] == 1500);

  // 加速はゆっくり（2000‰/s → 0.1秒で 200‰）
  run(d, 100, 0, 600);
  CHECK(d.appliedThr() > 150 && d.appliedThr() <= 220);
  run(d, 400, 0, 600);
  CHECK(d.appliedThr() == 600);
  CHECK(g_pwm_us[PCA_CH_ESC] > 1500);  // 前進
  // 停止はすぐ
  run(d, 20, 0, 0);
  CHECK(d.appliedThr() == 0 && g_pwm_us[PCA_CH_ESC] == 1500);

  // 前進のあとの後退: ブレーキ → ニュートラル → 後退
  run(d, 30, 0, -400);
  CHECK(d.appliedThr() == 0);                 // ブレーキ中は車は後ろに動かない
  CHECK(g_pwm_us[PCA_CH_ESC] < 1500);         // ブレーキのパルス（後退側）
  run(d, 150, 0, -400);
  CHECK(g_pwm_us[PCA_CH_ESC] == 1500);        // ニュートラル
  run(d, 300, 0, -400);
  CHECK(d.reversing() && d.appliedThr() < 0 && g_pwm_us[PCA_CH_ESC] < 1500);

  // 後退 → 止める → また後退: 今度はすぐ後退に入る
  run(d, 50, 0, 0);
  run(d, 30, 0, -400);
  CHECK(d.reversing());

  // ステアリング: + が左。center - range で 1100us
  run(d, 20, 1000, 0);
  CHECK(g_pwm_us[PCA_CH_STEER] == 1100);
  P.steer_invert = 1;
  run(d, 20, 1000, 0);
  CHECK(g_pwm_us[PCA_CH_STEER] == 1900);
  P.steer_invert = 0;

  // スロットル上限
  P.max_thr = 300;
  run(d, 1000, 0, 1000);
  CHECK(d.appliedThr() == 300);

  // 後退なしモード
  P.esc_mode = 2;
  run(d, 50, 0, 0);
  run(d, 500, 0, -500);
  CHECK(d.appliedThr() == 0 && g_pwm_us[PCA_CH_ESC] == 1500);
  P.esc_mode = 0;

  // チャンネル入れ替え（ch_esc=0, ch_steer=2）: 前のチャンネルは止まり、新しいチャンネルに出る
  P.ch_esc = 0;
  P.ch_steer = 2;
  run(d, 20, 1000, 0);
  CHECK(g_pwm_us[2] == 1100 && g_pwm_us[0] == 1500 && g_pwm_us[1] == 0);
  // 同じ番号にしたら ESC の信号だけ（ハンドルの信号が ESC に行かない）
  P.ch_steer = 0;
  run(d, 20, 1000, 0);
  CHECK(g_pwm_us[0] == 1500);
  P.ch_steer = 0;
  P.ch_esc = 1;
}

int main() {
  testProtocol();
  testParams();
  testTicks();
  testDrive();
  testPulseTable();
  testStopBrake();
  testStopBrakeBySpeed();
  if (fails) {
    printf("失敗 %d 件\n", fails);
    return 1;
  }
  printf("すべて成功\n");
  return 0;
}
