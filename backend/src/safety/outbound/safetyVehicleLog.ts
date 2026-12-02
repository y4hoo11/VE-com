// safety/outbound/safetyVehicleLog.ts
// 安全の車両の記録のポート（SafetyVehicleLog）の実装。文は今までと同じもの（safety/wording.ts）にして、共通の書き手（shared の VehicleLogWriter）で書く
import type { VehicleLogWriter } from '../../shared/application/vehicleLog';
import type { SafetyLogEvent, SafetyVehicleLog } from '../application/ports';
import { safetyLogEntry } from '../wording';

export class SafetyVehicleLogWriter implements SafetyVehicleLog {
  constructor(private readonly writer: VehicleLogWriter) {}

  write(vehicleId: string, event: SafetyLogEvent) {
    const { level, message } = safetyLogEntry(event);
    return this.writer.write({ vehicleId, level, message, ...(event.kind === 'EMERGENCY_REPORTED' ? { details: event.details } : {}) });
  }
}
