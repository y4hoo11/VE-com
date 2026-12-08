// fleet-monitoring/inbound/offlineWatcher.ts
// 通信の途切れの見回り（入口。外から始まる処理として、1秒ごとのタイマーを受ける）。中身はユースケース detectOffline。
// 前の見回りが終わっていなければ飛ばす。前は fleet-monitoring/heartbeatService.ts
import { OFFLINE_AFTER_MS } from '@ve-con/domain';
import type { DetectOffline } from '../application/detectOffline';
import { log } from '../log';


const CHECK_INTERVAL_MS = 1000;

export class OfflineWatcher {
  private timer: NodeJS.Timeout | null = null;
  private checking = false;

  constructor(private readonly detect: DetectOffline) {}

  start() {
    if (this.timer) return;
    this.timer = setInterval(() => void this.check(), CHECK_INTERVAL_MS);
    log.info({
      event: 'WATCHER_STARTED',
      msg: `通信断の見回りを始めた（${OFFLINE_AFTER_MS / 1000}秒 定期報告が無ければ通信断）`,
      detail: { watcher: 'offline', intervalMs: CHECK_INTERVAL_MS, offlineAfterMs: OFFLINE_AFTER_MS },
    });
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
      // DB が止まると1秒ごとに失敗するが、同じ失敗の繰り返しは記録の書き先が1分ごとにまとめる（shared/outbound/jsonLineLogger.ts）
      log.error({ event: 'OFFLINE_CHECK_FAILED', msg: '通信断の見回りが失敗した', err: e });
    } finally {
      this.checking = false;
    }
  }
}
