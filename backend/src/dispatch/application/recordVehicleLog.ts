// dispatch/application/recordVehicleLog.ts
// コミットしたあと（命令も送ったあと）に車両の記録を残す。記録に失敗しても、書き込みはもう済んでいるので、
// ユースケースは止めずにイベントを返す（画面に知らせが届くように）。失敗は開発者向けの記録に残す
import type { Logger, VehicleLog, VehicleLogEvent } from './ports';

export async function recordAfterCommit(vehicleLog: VehicleLog, logger: Logger, vehicleId: string, event: VehicleLogEvent): Promise<void> {
  try {
    await vehicleLog.record(vehicleId, event);
  } catch (e) {
    logger.error({ event: 'VEHICLE_LOG_WRITE_FAILED', msg: `${vehicleId} の車両の記録（${event.kind}）を書けなかった`, vehicleId, err: e, detail: { kind: event.kind } });
  }
}
