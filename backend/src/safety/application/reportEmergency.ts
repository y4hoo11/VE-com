// safety/application/reportEmergency.ts
// 車両から緊急停止の知らせ（MQTT の agv/{id}/emergency）が届いた（FLEET-010・011）。
// 原因を覚える → 異常停止中にする → 記録に残す（原因の細かいことは details に）→ 画面に状態と原因、記録を知らせる。
// まだ DB に無い車両（定期報告より先に届いた）は記録できないので、原因だけ覚えて何もしない。
// 緊急停止の命令を送り直していたら、届いたのでやめる（FLEET-037。記録と画面への知らせのあとに）
import type { EmergencyLatch } from './emergencyLatch';
import type { EstopRetry } from './estopRetry';
import type { SafetyEventPublisher } from './events';
import type { Logger, SafetyVehicleLog, SafetyVehicles } from './ports';

/** 届いた知らせ（入口が形を確かめて渡す） */
export interface EmergencyReport {
  vehicleId: string;
  /** 理由の文（無ければ既定の文。入口が決める） */
  reason: string;
  code: unknown;
  source: string | null;
  /** 届いたメッセージそのもの（記録の details に残す） */
  raw: Record<string, unknown>;
}

export type ReportEmergency = (report: EmergencyReport) => Promise<void>;

export function makeReportEmergency(deps: {
  latch: EmergencyLatch;
  vehicles: SafetyVehicles;
  vehicleLog: SafetyVehicleLog;
  events: SafetyEventPublisher;
  logger: Logger;
  retry: Pick<EstopRetry, 'stopped'>;
}): ReportEmergency {
  return async ({ vehicleId, reason, code, source, raw }) => {
    deps.logger.error({ event: 'EMERGENCY_REPORTED', msg: `${vehicleId} が緊急停止を知らせてきた: ${reason}`, vehicleId, detail: { code, source } });
    deps.latch.record(vehicleId, code);

    if (!(await deps.vehicles.markEmergency(vehicleId))) {
      deps.logger.warn({ event: 'EMERGENCY_FROM_UNKNOWN_VEHICLE', msg: `登録されていない車両 ${vehicleId} からの緊急停止なので、車両の記録には残さなかった`, vehicleId });
      await deps.retry.stopped(vehicleId);
      return;
    }
    const log = await deps.vehicleLog.write(vehicleId, { kind: 'EMERGENCY_REPORTED', reason, details: raw });
    deps.events.publish([
      { type: 'EmergencyReported', vehicleId, reason, code: typeof code === 'string' ? code : null, source },
      { type: 'VehicleLogWritten', log },
    ]);
    await deps.retry.stopped(vehicleId);
  };
}
