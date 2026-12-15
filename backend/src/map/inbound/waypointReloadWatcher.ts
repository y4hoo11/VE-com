// map/inbound/waypointReloadWatcher.ts
// 起動のときに DB の地点を読めなかったら、読めるまで 5 秒ごとに読み直す見回り（入口。外から始まる処理として、タイマーを受ける）。
// 読めたら、DB に地点を持っている地図すべてを全車両に送り、見回りをやめる（MAP-103）。
// 管理者が地点を見る・直すときに先に読めていたら（MAP-104）、次の見回りで送るだけにする。
// 一度読めたら、DB が切れても読み直さない（地点を書き換えるのは運行管理システムだけなので、覚えている地点は古くならない）
import type { WaypointEditing } from '../application/waypointEditing';
import { log } from '../log';

export const RELOAD_INTERVAL_MS = 5000;

export class WaypointReloadWatcher {
  private timer: NodeJS.Timeout | null = null;
  private checking = false;

  constructor(private readonly editing: Pick<WaypointEditing, 'load' | 'isLoaded' | 'publishAll'>) {}

  start() {
    if (this.timer) return;
    this.timer = setInterval(() => void this.check(), RELOAD_INTERVAL_MS);
    this.timer.unref();
  }

  /** 見回りを止める（読めたときと、テストで backend を閉じるとき） */
  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  async check() {
    if (this.checking || !this.timer) return;
    this.checking = true;
    try {
      if (!this.editing.isLoaded()) await this.editing.load();
      this.stop();
      this.editing.publishAll();
      log.info({ event: 'WAYPOINTS_RELOADED', msg: '起動のときに読めなかった DB の地点を読み、全車両に送った' });
    } catch (e) {
      // DB が止まっているあいだは 5 秒ごとに失敗するが、同じ失敗の繰り返しは記録の書き先が1分ごとにまとめる（shared/outbound/jsonLineLogger.ts）
      log.error({ event: 'DB_UNREACHABLE', msg: 'DB の地点を読めなかった（5 秒後に読み直す）', err: e });
    } finally {
      this.checking = false;
    }
  }
}
