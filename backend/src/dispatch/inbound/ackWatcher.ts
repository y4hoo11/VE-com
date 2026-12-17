// dispatch/inbound/ackWatcher.ts
// 命令の受け取りの見回り（入口。外から始まる処理として、0.5 秒ごとのタイマーを受ける）。
// 中身はユースケース：割り当ての受け取り（assignAck.checkTimeouts。DISPATCH-027）と、中止の受け取り（cancelAck.checkTimeouts。DISPATCH-040）
import type { DispatchEvent, DispatchEventPublisher } from '../application/events';
import type { Logger } from '../application/ports';

const WATCH_MS = 500;

export class AckWatcher {
  private timer: NodeJS.Timeout | null = null;
  private checking = false;

  constructor(private readonly deps: { checks: (() => Promise<DispatchEvent[]>)[]; events: DispatchEventPublisher; logger: Logger }) {}

  start() {
    if (this.timer) return;
    this.timer = setInterval(() => void this.check(), WATCH_MS);
  }

  /** 見回りを止める（テストで backend を閉じるとき） */
  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  private async check() {
    if (this.checking) return; // 前の見回りが終わっていなければ、重ねない
    this.checking = true;
    try {
      for (const check of this.deps.checks) {
        try {
          this.deps.events.publish(await check());
        } catch (err) {
          this.deps.logger.error({ event: 'TASK_ACK_CHECK_FAILED', msg: '命令の受け取りの見回りに失敗した', err });
        }
      }
    } finally {
      this.checking = false;
    }
  }
}
