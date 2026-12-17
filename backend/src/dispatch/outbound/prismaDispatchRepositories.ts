// dispatch/outbound/prismaDispatchRepositories.ts
// 運行管理のリポジトリ（dispatch/application/ports.ts）の Prisma での実装。
//   - dispatchRepositories(tx) … UnitOfWork（shared/outbound/prismaUnitOfWork.ts）がトランザクションの中で作る
//   - PrismaDispatchReader … トランザクションの外で読む
// 履歴の文は、今は今までと同じ文にして保存する（dispatch/wording.ts。コードで保存する形への移行は別の PR。docs/architecture.md の 11.4）
import { Prisma, TaskStatus, type PrismaClient } from '@prisma/client';
import { ACTIVE_TASK_STATUSES, FINISHED_TASK_STATUSES } from '@ve-con/domain';
import {
  AlreadyReissuedError,
  type AutoAssignTask,
  type DispatchReader,
  type DispatchRepositories,
  type TaskDetail,
  type TaskListQuery,
  type TaskRecord,
  type TaskView,
  type VehicleRecord,
} from '../application/ports';
import { taskHistoryNote } from '../wording';

const ACTIVE = [...ACTIVE_TASK_STATUSES];
const FINISHED = [...FINISHED_TASK_STATUSES];

// 一覧・1件で、タスクに付けるもの（作成者）。担当の車両は ID だけ（車両を削除しても ID は残る。FLEET-066）
const TASK_VIEW_INCLUDE = {
  createdByUser: { select: { id: true, username: true, email: true } },
} as const;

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
      async create(task) {
        try {
          return await tx.task.create({ data: task });
        } catch (e) {
          // 同じタスクからの再発行は1回だけ（tasks.reissued_from_task_id が一意）。先を越されたら断る
          if (task.reissuedFromTaskId && e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw new AlreadyReissuedError(task.reissuedFromTaskId);
          throw e;
        }
      },
      async updateIf(taskId, from, change) {
        const r = await tx.task.updateMany({ where: { id: taskId, status: from }, data: change });
        return r.count > 0 ? tx.task.findUnique({ where: { id: taskId } }) : null;
      },
      async reportProgressIfUnfinished(taskId, vehicleId, change) {
        // ロックしない。読み込んだあとに取り消されていたら書かない（終わっていないときだけ書く。DISPATCH-045）。
        // 割り当て待ちに戻していたら（割り当て先が変わっていたら）書かない（DISPATCH-027）
        const r = await tx.task.updateMany({ where: { id: taskId, assignedVehicleId: vehicleId, status: { notIn: FINISHED } }, data: change });
        return r.count > 0;
      },
      async revertToPendingIf(taskId, vehicleId) {
        const r = await tx.task.updateMany({
          where: { id: taskId, status: TaskStatus.ASSIGNED, assignedVehicleId: vehicleId },
          data: { status: TaskStatus.PENDING, assignedVehicleId: null },
        });
        return r.count > 0;
      },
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

  findTask(taskId: string): Promise<TaskRecord | null> {
    return this.prisma.task.findUnique({ where: { id: taskId } });
  }

  findVehicle(vehicleId: string): Promise<VehicleRecord | null> {
    return this.prisma.vehicle.findUnique({ where: { id: vehicleId }, select: VEHICLE_FIELDS });
  }

  countActiveForVehicle(vehicleId: string) {
    return countActive(this.prisma, vehicleId);
  }

  async assignedTasks() {
    const rows = await this.prisma.task.findMany({
      where: { status: TaskStatus.ASSIGNED, assignedVehicleId: { not: null } },
      select: {
        id: true,
        title: true,
        assignedVehicleId: true,
        histories: { where: { status: TaskStatus.ASSIGNED }, orderBy: { timestamp: 'desc' }, take: 1, select: { timestamp: true } },
      },
    });
    return rows.map((r) => ({ id: r.id, title: r.title, assignedVehicleId: r.assignedVehicleId!, assignedAt: r.histories[0]?.timestamp ?? null }));
  }

  async userExists(userId: string) {
    return (await this.prisma.user.findUnique({ where: { id: userId }, select: { id: true } })) !== null;
  }

  async isReissued(sourceTaskId: string) {
    return (await this.prisma.task.findUnique({ where: { reissuedFromTaskId: sourceTaskId }, select: { id: true } })) !== null;
  }

  listTasks(q: TaskListQuery): Promise<TaskView[]> {
    const where = q.statuses ? { status: { in: [...q.statuses] } } : q.excludeStatus ? { status: { not: q.excludeStatus } } : undefined;
    const orderBy =
      q.order === 'recentlyFinished'
        ? [{ completedAt: { sort: 'desc' as const, nulls: 'last' as const } }, { updatedAt: 'desc' as const }]
        : [{ createdAt: 'desc' as const }];
    return this.prisma.task.findMany({ where, orderBy, ...(q.limit !== undefined ? { take: q.limit } : {}), include: TASK_VIEW_INCLUDE });
  }

  async taskDetail(taskId: string): Promise<TaskDetail | null> {
    const task = await this.prisma.task.findUnique({
      where: { id: taskId },
      include: { ...TASK_VIEW_INCLUDE, histories: { orderBy: { timestamp: 'asc' } } },
    });
    // 履歴の id は BigInt なので文字列にする
    return task && { ...task, histories: task.histories.map((h) => ({ ...h, id: h.id.toString() })) };
  }
}
