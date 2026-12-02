// remote-operation/outbound/remoteVehicleLog.ts
// 遠隔操作の車両の記録のポート（RemoteVehicleLog）の実装。文は今までと同じもの（remote-operation/wording.ts）にし、
// 書いてすぐ画面に知らせる（shared の recordVehicleLog。前の socketService.recordLog と同じ）
import type { VehicleLogWriter } from '../../shared/application/vehicleLog';
import { recordVehicleLog } from '../../shared/outbound/prismaVehicleLogWriter';
import type { RemoteLogEvent, RemoteVehicleLog } from '../application/ports';
import { remoteLogEntry } from '../wording';

export class RemoteVehicleLogWriter implements RemoteVehicleLog {
  constructor(private readonly writer: VehicleLogWriter) {}

  record(vehicleId: string, event: RemoteLogEvent) {
    return recordVehicleLog(this.writer, { vehicleId, ...remoteLogEntry(event) });
  }
}
