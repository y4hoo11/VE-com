// safety/outbound/safetyVehicleLog.ts
// 安全の車両の記録のポート（SafetyVehicleLog）の実装。文は今までと同じもの（safety/wording.ts）にして、共通の書き手（shared の VehicleLogWriter）で書く
import type { VehicleLogWriter } from '../../shared/application/vehicleLog';
import type { SafetyLogEvent, SafetyVehicleLog } from '../application/ports';
import { safetyLogEntry } from '../wording';

// 技術の詳細。届いていない緊急停止の記録には、役割を選んでベルに出す知らせだという印を付ける
// （画面は、この記録からはベルに出さない。管理者にだけ、運行管理システムが別に送る。FLEET-036・037）
function details(event: SafetyLogEvent): { details?: Record<string, unknown> } {
  if (event.kind === 'EMERGENCY_REPORTED') return { details: event.details };
  if (event.kind === 'ESTOP_UNDELIVERED') return { details: { kind: 'NOTICE', notice: 'ESTOP_UNDELIVERED' } };
  return {};
}

export class SafetyVehicleLogWriter implements SafetyVehicleLog {
  constructor(private readonly writer: VehicleLogWriter) {}

  write(vehicleId: string, event: SafetyLogEvent) {
    const { level, message } = safetyLogEntry(event);
    return this.writer.write({ vehicleId, level, message, ...details(event) });
  }
}
