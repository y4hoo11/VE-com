// remote-operation/outbound/prismaRemoteVehicles.ts
// 遠隔操作が読む車両（RemoteVehicles）の Prisma での実装。読むだけ
import { TaskStatus, type PrismaClient } from '@prisma/client';
import type { RemoteVehicles, VehicleNames } from '../application/ports';

export class PrismaRemoteVehicles implements RemoteVehicles, VehicleNames {
  constructor(private readonly prisma: PrismaClient) {}

  async findStatus(vehicleId: string) {
    const v = await this.prisma.vehicle.findUnique({ where: { id: vehicleId }, select: { status: true } });
    return v?.status ?? null;
  }

  async findName(vehicleId: string) {
    const v = await this.prisma.vehicle.findUnique({ where: { id: vehicleId }, select: { name: true } });
    return v?.name ?? null;
  }

  countActiveTasks(vehicleId: string) {
    return this.prisma.task.count({ where: { assignedVehicleId: vehicleId, status: { in: [TaskStatus.ASSIGNED, TaskStatus.IN_PROGRESS] } } });
  }
}
