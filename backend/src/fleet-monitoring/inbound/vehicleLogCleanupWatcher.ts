// fleet-monitoring/inbound/vehicleLogCleanupWatcher.ts
// 古い車両の記録を消す見回り（入口。外から始まる処理として、1分ごとのタイマーを受ける）。中身はユースケース deleteOldVehicleLogs（SETTINGS-103）。
// 起動したときに1回消し、そのあとは日付が替わった直後（日付が替わってから最初のタイマー）に1日1回消す。
// 消せなかったら、次のタイマーでやり直す（運行は止めない）
import type { DeleteOldVehicleLogs } from '../application/deleteOldVehicleLogs';
import { log } from '../log';

const CHECK_INTERVAL_MS = 60 * 1000;

/** 運行管理システムの時計の日付（例: 2026-12-11） */
const dateOf = (d: Date) => `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;

export class VehicleLogCleanupWatcher {
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private doneDate: string | null = null; // 消し終えた日

  constructor(
    private readonly deleteOld: DeleteOldVehicleLogs,
    private readonly now: () => Date = () => new Date(),
  ) {}

  start() {
    if (this.timer) return;
    this.timer = setInterval(() => void this.check(), CHECK_INTERVAL_MS);
    this.timer.unref();
    void this.check();
  }

  /** 見回りを止める（テストで backend を閉じるとき） */
  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** 日付が替わっていたら（起動して最初も）、保存期間を過ぎた記録を消す */
  async check() {
    const today = dateOf(this.now());
    if (this.running || this.doneDate === today) return;
    this.running = true;
    try {
      await this.deleteOld();
      this.doneDate = today;
    } catch (e) {
      log.error({ event: 'VEHICLE_LOGS_DELETE_FAILED', msg: '保存期間を過ぎた車両の記録を消せなかった（次の見回りでやり直す）', err: e });
    } finally {
      this.running = false;
    }
  }
}
