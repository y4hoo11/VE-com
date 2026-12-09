// dispatch/inbound/assignAckWatcher.ts
// 割り当ての受け取りの見回り（入口。外から始まる処理として、0.5 秒ごとのタイマーを受ける）。中身はユースケース assignAck.checkTimeouts（DISPATCH-027）
import type { AssignAck } from '../application/assignAck';
import type { DispatchEventPublisher } from '../application/events';
import type { Logger } from '../application/ports';

const WATCH_MS = 500;

export class AssignAckWatcher {
  private timer: NodeJS.Timeout | null = null;

  constructor(private readonly deps: { assignAck: AssignAck; events: DispatchEventPublisher; logger: Logger }) {}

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
    try {
      this.deps.events.publish(await this.deps.assignAck.checkTimeouts());
    } catch (err) {
      this.deps.logger.error({ event: 'TASK_ACK_CHECK_FAILED', msg: '割り当ての受け取りの見回りに失敗した', err });
    }
  }
}
