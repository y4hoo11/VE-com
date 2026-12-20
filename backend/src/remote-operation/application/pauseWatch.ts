// remote-operation/application/pauseWatch.ts
// 一時停止が続いていることに気づけるようにする（REMOTE-072・073）。一時停止には期限が無く、勝手には再開しない（REMOTE-009）。
//   - paused  … 一時停止を送った。送った時刻を覚える（一時停止のまま、もう一度送っても、最初に送った時刻のまま）
//   - resumed … 再開を送った。忘れる
//   - check   … 見回り（remote-operation/inbound/pauseWatcher.ts）。一時停止を送ってから 10 分たっても再開を送っていなければ、
//               車両の記録に警告として残し、ログインしているオペレーターと管理者に知らせる。1回だけ（そのあと何分たっても増やさない）
// 覚えるのはメモリだけ（再起動すると忘れる）
import type { Clock, Logger, RemoteNotices, RemoteVehicleLog, VehicleNames } from './ports';

/** 一時停止が続いたら警告するまでの長さ [ms]（REMOTE-072） */
export const PAUSE_WARN_AFTER_MS = 10 * 60 * 1000;

export interface PauseWatch {
  paused(vehicleId: string): void;
  resumed(vehicleId: string): void;
  check(): Promise<void>;
}

export function makePauseWatch(deps: { vehicles: VehicleNames; vehicleLog: RemoteVehicleLog; notices: RemoteNotices; clock: Clock; logger: Logger }): PauseWatch {
  const pauses = new Map<string, { since: number; warned: boolean }>();
  return {
    paused(vehicleId) {
      if (!pauses.has(vehicleId)) pauses.set(vehicleId, { since: deps.clock.now().getTime(), warned: false });
    },
    resumed(vehicleId) {
      pauses.delete(vehicleId);
    },
    async check() {
      const now = deps.clock.now().getTime();
      for (const [vehicleId, p] of pauses) {
        if (p.warned || now - p.since < PAUSE_WARN_AFTER_MS) continue;
        p.warned = true;
        const vehicleName = (await deps.vehicles.findName(vehicleId)) ?? vehicleId;
        deps.logger.warn({ event: 'PAUSE_TOO_LONG', msg: `${vehicleId} は一時停止を送ってから ${PAUSE_WARN_AFTER_MS / 60000} 分たっても、再開を送っていない`, vehicleId });
        await deps.vehicleLog.record(vehicleId, { kind: 'PAUSE_TOO_LONG', vehicleName });
        deps.notices.pauseTooLong(vehicleId, vehicleName);
      }
    },
  };
}
