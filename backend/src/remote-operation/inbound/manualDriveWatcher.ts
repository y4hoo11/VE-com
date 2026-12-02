// remote-operation/inbound/manualDriveWatcher.ts
// 手動操縦の見回り（入口。外から始まる処理として、0.2 秒ごとのタイマーを受ける）。中身はユースケース manualDrive.checkTimeouts
import type { ManualDrive } from '../application/manualDrive';

const WATCH_MS = 200;

export class ManualDriveWatcher {
  private timer: NodeJS.Timeout | null = null;

  constructor(private readonly manualDrive: ManualDrive) {}

  start() {
    if (this.timer) return;
    this.timer = setInterval(() => this.manualDrive.checkTimeouts(), WATCH_MS);
  }

  /** 見回りを止める（テストで backend を閉じるとき） */
  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
}
