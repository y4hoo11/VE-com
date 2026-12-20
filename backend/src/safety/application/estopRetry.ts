// safety/application/estopRetry.ts
// 緊急停止の命令を、車両が異常停止中になるまで送り直す（FLEET-036・037。SAFETY-014・057 も同じ）。
// 緊急停止の命令は QoS 0 で、届かないことがある。受け取りの印は、車両が異常停止中になること（定期報告か緊急停止の知らせ）。
//   - sent    … 緊急停止の命令を送った（Web から押した・運行管理が DISPATCH-028・041 でかけた。きっかけで動きは変えない）
//   - check   … 見回り（safety/inbound/estopRetryWatcher.ts）。最後に送ってから 1000 ミリ秒たっても異常停止中にならなければ、もう一度送る。
//               1回目に送り直すときだけ、記録に異常として残し、画面の赤い帯と管理者のベルに出す（イベント）
//   - stopped … 車両が異常停止中を知らせた。送り直しをやめる。届いていないと知らせていたら、記録にお知らせとして残し、帯とベルの知らせを消す
// 送り直す前に、DB の車両の状態も見る：異常停止中なら届いたものとして stopped と同じにする。車両が消されていたら、黙ってやめる。
// DB を読めないときは、送り直しを止めない（安全のため。DB が止まっていても緊急停止は送り続ける）
// 覚えるのはメモリだけ（再起動すると忘れる。docs/architecture.md の 11.1 の表）
import type { SafetyEventPublisher } from './events';
import type { Clock, Logger, SafetyCommands, SafetyVehicleLog, SafetyVehicles } from './ports';

/** 緊急停止の命令を送り直す間 [ms]（FLEET-036） */
export const ESTOP_RETRY_MS = 1000;

export interface EstopRetry {
  /** 緊急停止の命令を送った */
  sent(vehicleId: string): void;
  /** 車両が異常停止中を知らせた（届いた） */
  stopped(vehicleId: string): Promise<void>;
  /** 見回り：1000 ミリ秒たっても届いていなければ、送り直す */
  check(): Promise<void>;
  /** 届いていないと知らせている車両（画面の赤い帯。つながったばかりの画面に送る） */
  undelivered(): string[];
}

interface Pending {
  lastSentAt: number;
  /** 届いていないと知らせたか（記録・帯・ベル） */
  notified: boolean;
  /** 届いていないと知らせている途中（記録を書き終わる前に届いたときに、順番を守るため） */
  notifying: Promise<void> | null;
}

export function makeEstopRetry(deps: {
  commands: SafetyCommands;
  vehicles: Pick<SafetyVehicles, 'findStatus'>;
  vehicleLog: SafetyVehicleLog;
  events: SafetyEventPublisher;
  clock: Clock;
  logger: Logger;
}): EstopRetry {
  const pending = new Map<string, Pending>();
  const undelivered = () => [...pending].filter(([, p]) => p.notified).map(([id]) => id);

  const notifyUndelivered = async (vehicleId: string, p: Pending) => {
    deps.logger.error({ event: 'ESTOP_UNDELIVERED', msg: `${vehicleId} が ${ESTOP_RETRY_MS} ミリ秒たっても異常停止中にならないので、緊急停止の命令を送り直す`, vehicleId });
    const log = await deps.vehicleLog.write(vehicleId, { kind: 'ESTOP_UNDELIVERED', vehicleId });
    deps.events.publish([{ type: 'VehicleLogWritten', log }]);
    // 記録を書いている間に届いていたら、帯とベルには出さない（stopped が消したあとに出さないため）
    if (pending.get(vehicleId) === p) deps.events.publish([{ type: 'EstopUndelivered', vehicleId, undelivered: undelivered() }]);
  };

  /** DB の車両の状態（読めなければ undefined） */
  const statusOf = async (vehicleId: string) => {
    try {
      return await deps.vehicles.findStatus(vehicleId);
    } catch (err) {
      deps.logger.error({ event: 'ESTOP_RETRY_CHECK_FAILED', msg: `緊急停止を送り直す前に ${vehicleId} の状態を読めなかったので、そのまま送り直す`, vehicleId, err });
      return undefined;
    }
  };

  const retry: EstopRetry = {
    sent(vehicleId) {
      const now = deps.clock.now().getTime();
      const p = pending.get(vehicleId);
      // もう送り直している車両に、また緊急停止をかけた：送った時刻だけ今にする（届いていない知らせは出したまま）
      if (p) p.lastSentAt = now;
      else pending.set(vehicleId, { lastSentAt: now, notified: false, notifying: null });
    },

    async stopped(vehicleId) {
      const p = pending.get(vehicleId);
      if (!p) return;
      pending.delete(vehicleId);
      if (!p.notified) return;
      await p.notifying?.catch(() => {});
      deps.logger.info({ event: 'ESTOP_DELIVERED', msg: `${vehicleId} が異常停止中になったので、緊急停止の命令の送り直しをやめた`, vehicleId });
      const log = await deps.vehicleLog.write(vehicleId, { kind: 'ESTOP_DELIVERED', vehicleId });
      deps.events.publish([
        { type: 'EstopDelivered', vehicleId, undelivered: undelivered() },
        { type: 'VehicleLogWritten', log },
      ]);
    },

    async check() {
      const now = deps.clock.now().getTime();
      const due = [...pending].filter(([, p]) => now - p.lastSentAt >= ESTOP_RETRY_MS);
      const notices: Promise<void>[] = [];
      for (const [vehicleId, p] of due) {
        const status = await statusOf(vehicleId);
        if (pending.get(vehicleId) !== p) continue; // 読んでいる間に届いた
        if (status === null) {
          pending.delete(vehicleId); // 車両が消された
          continue;
        }
        if (status === 'ERROR') {
          notices.push(retry.stopped(vehicleId));
          continue;
        }
        deps.commands.emergencyStop(vehicleId);
        p.lastSentAt = now;
        if (p.notified) continue;
        p.notified = true;
        // 始めるのを次の順番にして、先に notifying を覚える（すぐに届いても、stopped が記録の順番を待てるように）
        p.notifying = Promise.resolve().then(() => notifyUndelivered(vehicleId, p));
        notices.push(p.notifying);
      }
      await Promise.all(notices);
    },

    undelivered,
  };
  return retry;
}
