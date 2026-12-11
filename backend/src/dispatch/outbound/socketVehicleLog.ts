// dispatch/outbound/socketVehicleLog.ts
// 車両の記録のポート（VehicleLog）の実装。DB（vehicle_logs）に保存して、画面に新着の記録として知らせる（main/dispatch.ts が渡す shared の recordVehicleLog）。
// 文は今までと同じもの（dispatch/wording.ts）
import type { LogLevel } from '@prisma/client';
import type { VehicleLog } from '../application/ports';
import { vehicleLogEntry } from '../wording';

type RecordLog = (vehicleId: string, level: LogLevel, message: string, details?: Record<string, unknown>) => Promise<void>;

export class SocketVehicleLog implements VehicleLog {
  constructor(private readonly recordLog: RecordLog) {}

  async record(vehicleId: string, event: Parameters<VehicleLog['record']>[1]) {
    const { level, message, details } = vehicleLogEntry(vehicleId, event);
    await this.recordLog(vehicleId, level, message, details);
  }
}
