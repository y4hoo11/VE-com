// remote-operation/inbound/pauseWatcher.ts
// 一時停止の見回り（入口。外から始まる処理として、1 秒ごとのタイマーを受ける）。中身はユースケース pauseWatch.check（REMOTE-072）
import type { PauseWatch } from '../application/pauseWatch';
import { log } from '../log';

const WATCH_MS = 1000;

export class PauseWatcher {
  private timer: NodeJS.Timeout | null = null;

  constructor(private readonly pauses: PauseWatch) {}

  start() {
    if (this.timer) return;
    this.timer = setInterval(() => {
      this.pauses.check().catch((err) => log.error({ event: 'PAUSE_CHECK_FAILED', msg: '一時停止の見回りが失敗した', err }));
    }, WATCH_MS);
  }

  /** 見回りを止める（テストで backend を閉じるとき） */
  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
}
