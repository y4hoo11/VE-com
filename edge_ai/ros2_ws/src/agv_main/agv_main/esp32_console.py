"""ESP32 のパラメータを見たり変えたりするコンソール。

    ros2 run agv_main esp32_console                 （ポート自動検出）
    ros2 run agv_main esp32_console /dev/ttyACM0
    ※ serial_bridge が動いているとポートを取り合うので、先に止めてください
    > params                        一覧を表示
    > set steer_center_us 1530      変更（すぐ反映、電源を切ると戻る）
    > save                          ESP32 に保存（電源を切っても残る）
    > monitor                       テレメトリを 5 秒表示
    > thr 93                        スロットル 93‰ を 2 秒そのまま出す（車の前進。- なら後退）
    > thr -87 3 0                   スロットル -87‰ を 3 秒、ハンドル 0‰（秒は最長 5 秒）
    > zero / version / quit

thr（2026-12-18 から）:
  ラズパイの速さの換算（speed_model・min_throttle）を通さずに、スロットル（‰）をそのまま ESP32 に送る。
  タイヤを床から浮かせて、タイヤが回り始めるいちばん弱いスロットルを、前進・後退べつべつに探すのに使う。
  送る前に ESP32 のパラメータを読んで、出るパルス幅（µs）・車の前進か後退か・それを決めるパラメータ・
  max_thr で切られるかを表示し、確かめてから始める。走っている間は ESP32 が実際に出しているスロットルを表示する。
  Enter か Ctrl+C ですぐ止まる。

パラメータの意味は esp32_firmware/src/params.h を参照。
"""
from __future__ import annotations

import select
import sys
import time
from typing import Callable

from agv_main.esc_pulse import brake_us, explain, parse_params
from agv_main.esp32_link import Esp32Link

DEFAULT_S = 2.0     # thr の秒の初期値
MAX_S = 5.0         # thr の秒の上限（モーターが回らないまま電流が流れ続けないように）
SEND_HZ = 20.0      # D を送る速さ。ESP32 は wd_ms（300ms）指令が来ないと止まるので、それより十分短い間隔で送る
TEL_EVERY_S = 0.25  # 走っている間にテレメトリを表示する間隔

THR_USAGE = "使い方: thr <スロットル‰（-1000〜1000。+ が車の前進）> [秒（最長 5）] [ハンドル‰]"


def parse_thr_args(args: list[str]) -> tuple[int, float, int]:
    """thr のあとの引数 → (スロットル‰, 秒, ハンドル‰)。おかしければ ValueError（人に見せる文）"""
    if not args:
        raise ValueError(THR_USAGE)
    try:
        thr = int(args[0])
        sec = float(args[1]) if len(args) > 1 else DEFAULT_S
        steer = int(args[2]) if len(args) > 2 else 0
    except ValueError:
        raise ValueError(THR_USAGE) from None
    if thr == 0 or abs(thr) > 1000:
        raise ValueError("スロットルは -1000〜1000‰ で、0 以外にしてください")
    if not 0.0 < sec <= MAX_S:
        raise ValueError(f"秒は 0 より大きく {MAX_S:g} 秒までにしてください")
    if abs(steer) > 1000:
        raise ValueError("ハンドルは -1000〜1000‰ にしてください")
    return thr, sec, steer


def plan_lines(thr: int, sec: float, steer: int, p: dict, raw: dict | None = None) -> list[str]:
    """送る前に見せる説明（p = esc_pulse.parse_params の値、raw = ESP32 から読んだままのパラメータ）"""
    raw = raw or {}
    o = explain(thr, p)
    lines = [f"  送るスロットル {thr:+d}‰（ハンドル {steer:+d}‰）を {sec:g} 秒"]
    if o.pm == 0:
        lines.append("  後退なしの設定（esc_mode 2）なので、後退は出ません（パルスは 1500 µs のまま）")
        return lines
    lines.append(f"  車の{o.direction}。パルス幅 約 {o.us} µs（ニュートラル {p['esc_neutral_us']} µs）")
    lines.append(f"  このパルスを決める ESP32 のパラメータ: {o.param_text()} = {p[o.param]}"
                 f"（esc_deadband_us {p['esc_deadband_us']}）")
    if o.clipped:
        lines.append(f"  max_thr {p['max_thr']}‰ で切られて {o.pm:+d}‰ になります（パルスは切られたあとの値）")
    else:
        lines.append(f"  max_thr {p['max_thr']}‰ には当たりません")
    if o.pm < 0 and p["esc_mode"] == 0:
        lines.append(f"  後退は ESP32 が 2 度押しをするので、ブレーキ（brake_ms {p['brake_ms']}ms・約 {brake_us(p)} µs）→ "
                     f"ニュートラル（rev_arm_ms {p['rev_arm_ms']}ms）のあとに始まります"
                     f"（約 {(p['brake_ms'] + p['rev_arm_ms']) / 1000:.2f} 秒おくれる。すぐ前にも後退していれば、すぐ始まる）")
    if o.pm > 0:
        lines.append("  止めたあと、ESP32 が止まるときのブレーキをかけます（タイヤがすぐ止まるのが正しい）")
        us_stop = int(raw.get("us_stop_mm", 0) or 0)
        if us_stop > 0:
            lines.append(f"  超音波で {us_stop}mm より近くに物があると、前進は出ません（us_stop_mm）")
    return lines


def tel_line(elapsed: float, t: dict, thr: int, p: dict) -> str:
    """走っている間に見せる 1 行（t = テレメトリ。thr = 送っているスロットル‰）"""
    applied = int(round(float(t.get("thr", 0.0)) * 1000))
    if t.get("estop"):
        state = "非常停止中（動きません）"
    elif t.get("watchdog"):
        state = "指令が届いていない（watchdog）"
    elif t.get("us_stop"):
        state = "超音波で前進を止めている"
    elif applied == 0 and thr < 0:
        state = "後退の準備（ブレーキ → ニュートラル）"
    elif applied == 0:
        state = "まだ出ていない"
    else:
        o = explain(applied, p)
        state = f"車の{o.direction}・約 {o.us} µs"
    return f"  {elapsed:4.2f}秒  ESP32 が出しているスロットル {applied:+4d}‰（{state}）  電池 {float(t.get('vbat', 0.0)):.2f}V"


def drive_for(esp, thr: int, sec: float, steer: int, last: dict, p: dict,
              stop_requested: Callable[[], bool], out: Callable[[str], None] = print,
              clock: Callable[[], float] = time.monotonic, sleep: Callable[[float], None] = time.sleep) -> tuple[str, int]:
    """sec 秒のあいだ D を送り続け、最後に必ず止める。(止めた理由, ESP32 が出したスロットルのいちばん強い‰)"""
    why = "時間切れ"
    seq = 0
    peak = 0
    t0 = clock()
    next_tel = t0
    try:
        while True:
            now = clock()
            if now - t0 >= sec:
                break
            if stop_requested():
                why = "Enter で止めた"
                break
            seq += 1
            esp.send_drive(seq, steer / 1000.0, thr / 1000.0)
            t = dict(last)
            if t:
                a = int(round(float(t.get("thr", 0.0)) * 1000))
                peak = a if abs(a) > abs(peak) else peak
            if now >= next_tel:
                next_tel += TEL_EVERY_S
                out(tel_line(now - t0, t, thr, p) if t else "  テレメトリが届いていません")
            sleep(1.0 / SEND_HZ)
    except KeyboardInterrupt:
        why = "Ctrl+C で止めた"
    finally:
        for _ in range(3):   # 1 回だけだと取りこぼすことがあるので
            esp.send_stop()
            sleep(0.02)
    return why, peak


def read_params(esp, wait_s: float = 0.6) -> tuple[dict | None, dict]:
    """ESP32 のパラメータを読み直す。(パルスの計算用, 読んだままの値)"""
    esp.params.clear()
    esp.request_params()
    time.sleep(wait_s)
    raw = dict(esp.params)
    return parse_params(raw), raw


def _enter_pressed() -> bool:
    """Enter が押されたか（待たずに調べる。Linux のみ。調べられなければ False）"""
    try:
        r, _, _ = select.select([sys.stdin], [], [], 0)
    except (ValueError, OSError):
        return False
    if r:
        sys.stdin.readline()
        return True
    return False


def cmd_thr(esp, args: list[str], last: dict, ask: Callable[[str], str] = input,
            out: Callable[[str], None] = print, stop_requested: Callable[[], bool] = _enter_pressed,
            params_wait_s: float = 0.6) -> None:
    """thr コマンド: 説明を見せて、確かめてから、決めた秒だけスロットルを送る"""
    try:
        thr, sec, steer = parse_thr_args(args)
    except ValueError as e:
        out(f"  {e}")
        return
    if not esp.online:
        out("  ESP32 から返事がありません。つながりを確かめてください")
        return
    if last.get("estop"):
        out("  ESP32 が非常停止中です（動きません）。非常停止を解除してから")
        return
    p, raw = read_params(esp, params_wait_s)
    if p is None:
        out("  ESP32 のパラメータが読めませんでした。出るパルスが分からないので、送りません")
        return
    for line in plan_lines(thr, sec, steer, p, raw):
        out(line)
    if explain(thr, p).pm == 0:
        return
    out("  ※ タイヤを床から浮かせてください。止めるときは Enter か Ctrl+C")
    try:
        ans = ask("  浮かせましたか？ y か Enter で始める（ほかは中止）: ").strip().lower()
    except (EOFError, KeyboardInterrupt):
        ans = "n"
    if ans not in ("", "y", "yes"):
        out("  中止しました")
        return
    why, peak = drive_for(esp, thr, sec, steer, last, p, stop_requested, out)
    out(f"  止めました（{why}）。ESP32 が出したスロットルのいちばん強い値: {peak:+d}‰"
        + (f"（約 {explain(peak, p).us} µs）" if peak else ""))
    out("  タイヤが回り始めなかったら、少しずつ（5‰ ずつなど）強くして、もう一度")


def main() -> None:
    port = sys.argv[1] if len(sys.argv) > 1 else "auto"
    last: dict = {}
    esp = Esp32Link(port, 115200,
                    on_telemetry=lambda t: last.update(t),
                    on_alert=lambda c, t: print(f"  [ESP32] {c} {t}"))
    esp.start()
    for _ in range(30):
        if esp.online:
            break
        time.sleep(0.1)
    print(f"ESP32: {esp.port} {'接続OK' if esp.online else '応答なし'}  情報: {','.join(esp.info)}")
    while True:
        try:
            line = input("> ").strip()
        except (EOFError, KeyboardInterrupt):
            break
        if not line:
            continue
        parts = line.split()
        cmd = parts[0].lower()
        if cmd in ("quit", "exit", "q"):
            break
        elif cmd == "params":
            esp.params.clear()
            esp.request_params()
            time.sleep(0.5)
            for k, v in esp.params.items():
                print(f"  {k:16s} = {v}")
        elif cmd == "set" and len(parts) == 3:
            esp.set_param(parts[1], int(parts[2]))
            time.sleep(0.2)
            print(f"  {parts[1]} = {esp.params.get(parts[1], '?')}")
        elif cmd == "save":
            esp.save_params()
            time.sleep(0.3)
        elif cmd == "zero":
            esp.zero_yaw()
        elif cmd == "version":
            esp.write(b"$V*56\n")
            time.sleep(0.3)
            print("  ", ",".join(esp.info))
        elif cmd == "monitor":
            t0 = time.time()
            while time.time() - t0 < 5:
                if last:
                    print(f"  yaw {last['yaw_deg']:+7.2f}  gz {last['gz_dps']:+6.2f}  vbat {last['vbat']:.2f}V  "
                          f"us {last['us_mm']}mm  thr {last['thr']:+.2f} steer {last['steer']:+.2f}  flags {last['flags']}")
                time.sleep(0.25)
        elif cmd == "thr":
            cmd_thr(esp, parts[1:], last)
        else:
            print(__doc__)
    esp.stop()


if __name__ == "__main__":
    main()
