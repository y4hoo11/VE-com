// fleet-monitoring/outbound/fleetVehicleLog.ts
// 車両の状態監視の車両の記録のポート（FleetVehicleLog）の実装。文は今までと同じもの（fleet-monitoring/wording.ts）にして、共通の書き手（shared の VehicleLogWriter）で書く
import type { VehicleLogWriter } from '../../shared/application/vehicleLog';
import type { FleetLogEvent, FleetVehicleLog } from '../application/ports';
import { fleetLogEntry } from '../wording';

export class FleetVehicleLogWriter implements FleetVehicleLog {
  constructor(private readonly writer: VehicleLogWriter) {}

  write(vehicleId: string, event: FleetLogEvent) {
    return this.writer.write({ vehicleId, ...fleetLogEntry(event) });
  }
}
