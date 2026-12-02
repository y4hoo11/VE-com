// dispatch/outbound/prismaDispatchRepositories.ts
// 運行管理のリポジトリ（dispatch/application/ports.ts）の Prisma での実装。
//   - dispatchRepositories(tx) … UnitOfWork（shared/outbound/prismaUnitOfWork.ts）がトランザクションの中で作る
//   - PrismaDispatchReader … トランザクションの外で読む
// 履歴の文は、今は今までと同じ文にして保存する（dispatch/wording.ts。コードで保存する形への移行は別の PR。docs/architecture.md の 11.4）
import { TaskStatus, type Prisma, type PrismaClient } from '@prisma/client';
import { ACTIVE_TASK_STATUSES } from '@ve-con/domain';
import type { AutoAssignTask, DispatchReader, DispatchRepositories, TaskRecord, VehicleRecord } from '../application/ports';
import { taskHistoryNote } from '../wording';

const ACTIVE = [...ACTIVE_TASK_STATUSES];

// 割り当ての判断に使う車両の項目
const VEHICLE_FIELDS = { id: true, status: true, batteryLevel: true, currentX: true, currentY: true, currentMapId: true, lastHeartbeat: true } as const;

type Db = Prisma.TransactionClient | PrismaClient;

export function dispatchRepositories(tx: Prisma.TransactionClient): DispatchRepositories {
  return {
    tasks: {
      async lock(taskId) {
        await tx.$queryRaw`SELECT id FROM tasks WHERE id = ${taskId} FOR UPDATE`;
      },
      // DB の行をそのまま返す（項目は TaskRecord と同じ。手動の割り当ての応答は、この形をそのまま返している）
      findById: (taskId): Promise<TaskRecord | null> => tx.task.findUnique({ where: { id: taskId } }),
      async assignIfPending(taskId, vehicleId) {
        const r = await tx.task.updateMany({
          where: { id: taskId, status: TaskStatus.PENDING },
          data: { assignedVehicleId: vehicleId, status: TaskStatus.ASSIGNED },
        });
        return r.count > 0;
      },
      async changeStatusIf(taskId, from, to, opts = {}) {
        const r = await tx.task.updateMany({
          where: { id: taskId, status: from },
          data: { status: to, ...(opts.completedAt ? { completedAt: opts.completedAt } : {}) },
        });
        return r.count > 0;
      },
      countActiveForVehicle: (vehicleId, exceptTaskId) => countActive(tx, vehicleId, exceptTaskId),
    },
    vehicles: {
      async lock(vehicleId) {
        const rows = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM vehicles WHERE id = ${vehicleId} FOR UPDATE`;
        return rows.length > 0;
      },
      findById: (vehicleId): Promise<VehicleRecord | null> => tx.vehicle.findUnique({ where: { id: vehicleId }, select: VEHICLE_FIELDS }),
      async changeStatusIf(vehicleId, from, to) {
        const r = await tx.vehicle.updateMany({ where: { id: vehicleId, status: from }, data: { status: to } });
        return r.count > 0;
      },
    },
    histories: {
      async add(taskId, status, event) {
        await tx.taskHistory.create({ data: { taskId, status, note: taskHistoryNote(event) } });
      },
    },
  };
}

function countActive(db: Db, vehicleId: string, exceptTaskId?: string) {
  return db.task.count({
    where: { assignedVehicleId: vehicleId, status: { in: ACTIVE }, ...(exceptTaskId ? { id: { not: exceptTaskId } } : {}) },
  });
}

export class PrismaDispatchReader implements DispatchReader {
  constructor(private readonly prisma: PrismaClient) {}

  findTaskAssignee(taskId: string) {
    return this.prisma.task.findUnique({ where: { id: taskId }, select: { assignedVehicleId: true } });
  }

  pendingAutoAssignTasks(): Promise<AutoAssignTask[]> {
    return this.prisma.task.findMany({
      where: { status: TaskStatus.PENDING, autoAssign: true },
      select: { id: true, title: true, priority: true, startLocation: true, targetLocation: true, scheduledAt: true, createdAt: true },
    });
  }

  vehicles(): Promise<VehicleRecord[]> {
    return this.prisma.vehicle.findMany({ select: VEHICLE_FIELDS });
  }

  async vehicleIdsWithActiveTasks(): Promise<string[]> {
    const rows = await this.prisma.task.findMany({
      where: { status: { in: ACTIVE }, assignedVehicleId: { not: null } },
      select: { assignedVehicleId: true },
    });
    return rows.map((r) => r.assignedVehicleId!);
  }
}
