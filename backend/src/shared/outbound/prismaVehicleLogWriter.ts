// shared/outbound/prismaVehicleLogWriter.ts
// 車両の記録のポート（shared/application/vehicleLog.ts）の Prisma での実装と、画面への新着の知らせ（log:new）。
// 前は shared/socketService.ts の recordLog（書いてすぐ知らせる）だった。recordVehicleLog は同じ動き（ほかのコンテキストの出口が使う）
import type { LogLevel, Prisma, PrismaClient } from '@prisma/client';
import type { LogPayload } from '../types';
import type { VehicleLogEntry, VehicleLogWriter, WrittenVehicleLog } from '../application/vehicleLog';
import { socketServer } from '../socketServer';

export class PrismaVehicleLogWriter implements VehicleLogWriter {
  constructor(private readonly prisma: PrismaClient) {}

  async write(entry: VehicleLogEntry): Promise<WrittenVehicleLog> {
    const log = await this.prisma.vehicleLog.create({
      data: {
        vehicleId: entry.vehicleId,
        logLevel: entry.level as LogLevel,
        message: entry.message,
        ...(entry.details ? { details: entry.details as Prisma.InputJsonObject } : {}),
      },
    });
    return { ...entry, id: log.id.toString(), timestamp: log.timestamp };
  }
}

/** 画面へ送る新着の記録の形（log:new） */
export function toLogPayload(log: WrittenVehicleLog): LogPayload {
  return {
    id: log.id,
    vehicleId: log.vehicleId,
    level: log.level as LogLevel,
    message: log.message,
    ...(log.details ? { details: log.details } : {}),
    timestamp: log.timestamp.toISOString(),
  };
}

/** 新着の記録を画面に知らせる */
export function notifyVehicleLog(log: WrittenVehicleLog) {
  socketServer.broadcast('log:new', toLogPayload(log));
}

/** 書いて、すぐ画面に知らせる（前の socketService.recordLog と同じ） */
export async function recordVehicleLog(writer: VehicleLogWriter, entry: VehicleLogEntry): Promise<void> {
  notifyVehicleLog(await writer.write(entry));
}
