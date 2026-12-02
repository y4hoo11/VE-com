// safety/outbound/prismaSafety.ts
// 安全のポートの Prisma での実装：車両の状態（SafetyVehicles）と、原因を読み直すための記録（EmergencyHistory）
import { LogLevel, VehicleStatus, type PrismaClient } from '@prisma/client';
import type { EmergencyHistory, SafetyVehicles } from '../application/ports';
import { RELEASE_LOG_PREFIX } from '../wording';

export class PrismaSafetyVehicles implements SafetyVehicles {
  constructor(private readonly prisma: PrismaClient) {}

  async findStatus(vehicleId: string) {
    const v = await this.prisma.vehicle.findUnique({ where: { id: vehicleId }, select: { status: true } });
    return v?.status ?? null;
  }

  async markEmergency(vehicleId: string) {
    const r = await this.prisma.vehicle.updateMany({ where: { id: vehicleId }, data: { status: VehicleStatus.ERROR } });
    return r.count > 0;
  }

  async releaseIfInEmergency(vehicleId: string) {
    const r = await this.prisma.vehicle.updateMany({ where: { id: vehicleId, status: VehicleStatus.ERROR }, data: { status: VehicleStatus.IDLE } });
    return r.count > 0;
  }
}

export class PrismaEmergencyHistory implements EmergencyHistory {
  constructor(private readonly prisma: PrismaClient) {}

  async lastReleaseAt(vehicleId: string) {
    const ack = await this.prisma.vehicleLog.findFirst({
      where: { vehicleId, logLevel: LogLevel.INFO, message: { startsWith: RELEASE_LOG_PREFIX } },
      orderBy: { timestamp: 'desc' },
      select: { timestamp: true },
    });
    return ack?.timestamp ?? null;
  }

  async errorsSince(vehicleId: string, since: Date) {
    const errors = await this.prisma.vehicleLog.findMany({
      where: { vehicleId, logLevel: LogLevel.ERROR, timestamp: { gt: since } },
      orderBy: { timestamp: 'desc' },
      take: 50,
      select: { details: true, timestamp: true },
    });
    // Web の緊急停止の記録（details なし）は code が無い = 原因不明（送らない側）
    return errors.map((e) => ({ code: (e.details as { code?: unknown } | null)?.code, at: e.timestamp }));
  }
}
