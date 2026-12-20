// safety/inbound/estopRetryWatcher.ts
// 緊急停止の送り直しの見回り（入口。外から始まる処理として、0.1 秒ごとのタイマーを受ける）。中身はユースケース estopRetry.check（FLEET-036）。
// 1000 ミリ秒ごとに送り直すので、見回りは細かく回し、送り直しの間が 1000 ミリ秒から大きくずれないようにする
import type { EstopRetry } from '../application/estopRetry';
import { log } from '../log';

const WATCH_MS = 100;

export class EstopRetryWatcher {
  private timer: NodeJS.Timeout | null = null;

  constructor(private readonly retry: EstopRetry) {}

  start() {
    if (this.timer) return;
    this.timer = setInterval(() => {
      this.retry.check().catch((err) => log.error({ event: 'ESTOP_RETRY_CHECK_FAILED', msg: '緊急停止の送り直しの見回りが失敗した', err }));
    }, WATCH_MS);
  }

  /** 見回りを止める（テストで backend を閉じるとき） */
  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
}
