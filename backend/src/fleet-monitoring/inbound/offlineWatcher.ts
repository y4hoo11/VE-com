// fleet-monitoring/inbound/offlineWatcher.ts
// 通信の途切れの見回り（入口。外から始まる処理として、1秒ごとのタイマーを受ける）。中身はユースケース detectOffline。
// 前の見回りが終わっていなければ飛ばす。前は fleet-monitoring/heartbeatService.ts
import { OFFLINE_AFTER_MS } from '@ve-con/domain';
import type { DetectOffline } from '../application/detectOffline';

const CHECK_INTERVAL_MS = 1000;

export class OfflineWatcher {
  private timer: NodeJS.Timeout | null = null;
  private checking = false;

  constructor(private readonly detect: DetectOffline) {}

  start() {
    if (this.timer) return;
    this.timer = setInterval(() => void this.check(), CHECK_INTERVAL_MS);
    console.log(`[オフライン検知] 開始（${OFFLINE_AFTER_MS / 1000}秒 telemetry が無ければオフライン）`);
  }

  /** 見回りを止める（テストで backend を閉じるとき） */
  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  private async check() {
    if (this.checking) return; // 前回の確認が終わっていなければ飛ばす
    this.checking = true;
    try {
      await this.detect();
    } catch (e) {
      console.error('オフライン検知のエラー:', e);
    } finally {
      this.checking = false;
    }
  }
}
