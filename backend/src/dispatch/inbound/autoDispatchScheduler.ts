// dispatch/inbound/autoDispatchScheduler.ts
// 自動割り当てを、いつ走らせるか（入口。外から始まる処理として、タイマーときっかけを受ける）。
//   いつ … 数秒ごとの見回り ＋ kick()（運行管理の中のきっかけはドメインイベントから main/dispatch.ts が呼ぶ。ほかのコンテキストからは、そのイベントを onRequest で購読して。main/dispatch.ts）
//   何を … ユースケース runAutoDispatch（dispatch/application/runAutoDispatch.ts）
// 同時に2つ走らないよう、1つずつ順番に動かす（走っている間に頼まれたら、終わってからもう1回）。
// 割り当てていない理由は、ここがメモリに持つ（再起動すると消え、次の見回りで作り直す。docs/architecture.md の 11.1 の表）。
// バックエンドを2つ以上同時に動かすことは考えていない（そのときは DB のロックに替える）
import type { Clock } from '../../shared/application/clock';
import type { DispatchEventPublisher } from '../application/events';
import type { AutoWaitingReason, RunAutoDispatch } from '../application/runAutoDispatch';
import { loggerFor } from '../../shared/outbound/logging';

const log = loggerFor('dispatch');

export interface AutoDispatchSchedulerDeps {
  run: RunAutoDispatch;
  events: DispatchEventPublisher;
  clock: Clock;
  intervalMs: number;
  /** ほかのコンテキストからのきっかけを受け取る口を登録する（見回りを始めるときに1回呼ぶ） */
  onRequest: (listener: (reason: string) => void) => void;
}

export class AutoDispatchScheduler {
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private again = false;
  private enabled = false;
  private lastRunAt: Date | null = null;
  // 割り当てていないタスク → 理由（タスク一覧に出す）
  private waiting = new Map<string, AutoWaitingReason>();

  constructor(private readonly deps: AutoDispatchSchedulerDeps) {}

  start() {
    if (this.timer) return;
    this.deps.onRequest((reason) => this.kick(reason));
    this.timer = setInterval(() => this.kick('定期'), this.deps.intervalMs);
    log.info({
      event: 'WATCHER_STARTED',
      msg: `自動割り当ての見回りを始めた（${this.deps.intervalMs / 1000}秒ごと。ON/OFF は設定「自動割り当て」）`,
      detail: { watcher: 'auto-dispatch', intervalMs: this.deps.intervalMs },
    });
    this.kick('起動');
  }

  /** 見回りを止める（テストで backend を閉じるとき） */
  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** 割り当てをやり直す。走っている最中なら、終わってからもう1回だけ走る */
  kick(_reason: string) {
    if (this.running) {
      this.again = true;
      return;
    }
    void this.loop();
  }

  /** すぐに1回走らせて、割り当てた件数を返す（POST /api/dispatch/auto/run）。走っている分が終わるのを待ってから走る */
  async runNow(): Promise<number> {
    while (this.running) await new Promise((r) => setTimeout(r, 50));
    this.running = true;
    try {
      return await this.runOnce();
    } finally {
      this.running = false;
      // 走っている間に頼まれた分（と、競合で決め直す分）を取りこぼさない
      if (this.again) this.kick('もう一度');
    }
  }

  /** タスク一覧に出す「割り当てていない理由」 */
  noteFor(taskId: string): AutoWaitingReason | null {
    return this.waiting.get(taskId) ?? null;
  }

  status() {
    return { enabled: this.enabled, intervalMs: this.deps.intervalMs, lastRunAt: this.lastRunAt, waiting: this.waiting as ReadonlyMap<string, AutoWaitingReason> };
  }

  private async loop() {
    this.running = true;
    try {
      do {
        this.again = false;
        await this.runOnce();
      } while (this.again);
    } catch (e) {
      log.error({ event: 'AUTO_ASSIGN_FAILED', msg: '自動割り当ての見回りが失敗した', err: e });
    } finally {
      this.running = false;
    }
  }

  /** 1回分。割り当てた件数を返す */
  private async runOnce(): Promise<number> {
    this.lastRunAt = this.deps.clock.now();
    const r = await this.deps.run({ onEnabled: (enabled) => (this.enabled = enabled) });
    this.enabled = r.enabled;
    if (r.again) this.again = true;
    this.deps.events.publish(r.events);
    this.setWaiting(r.waiting);
    return r.assigned;
  }

  private setWaiting(next: Map<string, AutoWaitingReason>) {
    const key = (m: Map<string, AutoWaitingReason>) => JSON.stringify([...m].sort(([a], [b]) => a.localeCompare(b)));
    const changed = key(next) !== key(this.waiting);
    this.waiting = next;
    if (changed) this.deps.events.publish([{ type: 'TasksChanged' }]); // 画面のタスク一覧の「理由」を出し直す
  }
}
