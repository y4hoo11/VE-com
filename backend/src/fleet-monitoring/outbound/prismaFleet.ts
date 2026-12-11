// fleet-monitoring/outbound/prismaFleet.ts
// 車両の状態監視のポートの Prisma での実装：トランザクションの中のリポジトリ（fleetRepositories。車両の削除）、外で読み書きする口（定期報告を写すのもここ）、車両の記録の一覧
import { LogLevel, Prisma, TaskStatus, VehicleStatus, type PrismaClient } from '@prisma/client';
import { HEARTBEAT_WATCHED_STATUSES } from '@ve-con/domain';
import type {
  VehicleLogCleaner,
  FleetRepositories,
  FleetVehicles,
  TelemetryChange,
  TelemetryNewVehicle,
  TelemetryWriter,
  VehicleLogQuery,
  VehicleLogReader,
} from '../application/ports';

type Db = PrismaClient | Prisma.TransactionClient;
const ACTIVE = [TaskStatus.ASSIGNED, TaskStatus.IN_PROGRESS];

const countActiveTasks = (db: Db, vehicleId: string) =>
  db.task.count({ where: { assignedVehicleId: vehicleId, status: { in: ACTIVE } } });

export function fleetRepositories(tx: Prisma.TransactionClient): FleetRepositories {
  return {
    vehicles: {
      async lock(vehicleId) {
        const rows = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM vehicles WHERE id = ${vehicleId} FOR UPDATE`;
        return rows.length > 0;
      },
      countActiveTasks: (vehicleId) => countActiveTasks(tx, vehicleId),
      async delete(vehicleId) {
        await tx.vehicle.delete({ where: { id: vehicleId } });
      },
    },
  };
}

/** 通信の途切れを見張る条件（domain の isHeartbeatStale と同じ。前の fleet-monitoring/heartbeatService.ts とも同じ） */
const staleWhere = (deadline: Date, excluded: readonly string[]): Prisma.VehicleWhereInput => ({
  status: { in: [...HEARTBEAT_WATCHED_STATUSES] },
  id: { notIn: [...excluded] },
  OR: [{ lastHeartbeat: null }, { lastHeartbeat: { lt: deadline } }],
});

export class PrismaFleetVehicles implements FleetVehicles, TelemetryWriter {
  constructor(private readonly prisma: PrismaClient) {}

  async findStatus(vehicleId: string) {
    const v = await this.prisma.vehicle.findUnique({ where: { id: vehicleId }, select: { status: true } });
    return v?.status ?? null;
  }

  upsertFromTelemetry(vehicleId: string, change: TelemetryChange, create: TelemetryNewVehicle) {
    // 前の shared/mqttService.ts と同じ書き方（トランザクションにしない。届いた値を確かめずに使う項目もそのまま。形の違う値は DB が断る）
    return this.prisma.vehicle.upsert({
      where: { id: vehicleId },
      update: {
        batteryLevel: change.batteryLevel,
        status: change.status,
        currentX: change.currentX,
        currentY: change.currentY,
        currentTheta: change.currentTheta,
        currentMapId: change.currentMapId as string | undefined,
        lastHeartbeat: change.lastHeartbeat,
      },
      create: {
        id: vehicleId,
        name: create.name as string,
        batteryLevel: create.batteryLevel,
        status: create.status as VehicleStatus,
        currentX: create.currentX as number,
        currentY: create.currentY as number,
        currentTheta: create.currentTheta as number,
        currentMapId: create.currentMapId as string | null,
        lastHeartbeat: create.lastHeartbeat,
      },
    });
  }

  findById(vehicleId: string) {
    return this.prisma.vehicle.findUnique({ where: { id: vehicleId } });
  }

  async exists(vehicleId: string) {
    return (await this.prisma.vehicle.findUnique({ where: { id: vehicleId }, select: { id: true } })) !== null;
  }

  list() {
    return this.prisma.vehicle.findMany({ orderBy: { id: 'asc' } });
  }

  async detail(vehicleId: string) {
    const found = await this.prisma.vehicle.findUnique({ where: { id: vehicleId } });
    if (!found) return null;
    // 担当したタスク（新しい順に10件）。タスクは車両と DB でつないでいないので、ID で引く（FLEET-066）
    const tasks = await this.prisma.task.findMany({ where: { assignedVehicleId: vehicleId }, take: 10, orderBy: { createdAt: 'desc' } });
    const vehicle = { ...found, tasks };
    // BigInt を文字列にして JSON にできる形にする（前の agvController.ts と同じ）
    return JSON.parse(JSON.stringify(vehicle, (_, value) => (typeof value === 'bigint' ? value.toString() : value)));
  }

  async findStale(deadline: Date, excluded: readonly string[]) {
    const rows = await this.prisma.vehicle.findMany({ where: staleWhere(deadline, excluded), select: { id: true } });
    return rows.map((r) => r.id);
  }

  async markOfflineIfStale(vehicleId: string, deadline: Date, excluded: readonly string[]) {
    const r = await this.prisma.vehicle.updateMany({ where: { AND: [{ id: vehicleId }, staleWhere(deadline, excluded)] }, data: { status: VehicleStatus.OFFLINE } });
    return r.count > 0;
  }

  async markOfflineUnless(vehicleId: string, keep: readonly VehicleStatus[]) {
    const r = await this.prisma.vehicle.updateMany({ where: { id: vehicleId, status: { notIn: [...keep] } }, data: { status: VehicleStatus.OFFLINE } });
    return r.count > 0;
  }

  create(vehicle: { id: string; name: string; status: VehicleStatus; cameraUrl: string | null | undefined; camera2Url: string | null | undefined }) {
    return this.prisma.vehicle.create({ data: vehicle });
  }

  update(vehicleId: string, change: { name: string; cameraUrl: string | null | undefined; camera2Url: string | null | undefined }) {
    return this.prisma.vehicle.update({ where: { id: vehicleId }, data: change });
  }

  async changeStatusIf(vehicleId: string, from: VehicleStatus, change: { status: VehicleStatus; lastHeartbeat?: Date }) {
    const r = await this.prisma.vehicle.updateMany({ where: { id: vehicleId, status: from }, data: change });
    if (r.count === 0) return null;
    return this.prisma.vehicle.findUnique({ where: { id: vehicleId } });
  }
}

/** 古い車両の記録を消す（SETTINGS-103）。記録は車両と DB でつないでいないので、削除した車両の記録も同じ条件で消える */
export class PrismaVehicleLogCleaner implements VehicleLogCleaner {
  constructor(private readonly prisma: PrismaClient) {}

  async deleteBefore(time: Date) {
    return (await this.prisma.vehicleLog.deleteMany({ where: { timestamp: { lt: time } } })).count;
  }
}

export class PrismaVehicleLogReader implements VehicleLogReader {
  constructor(private readonly prisma: PrismaClient) {}

  async list(query: VehicleLogQuery) {
    const { vehicleId, levels, from, to, q, limit, offset } = query;
    const where = {
      ...(vehicleId ? { vehicleId } : {}),
      ...(levels.length ? { logLevel: { in: levels as LogLevel[] } } : {}),
      ...(from || to ? { timestamp: { ...(from ? { gte: from } : {}), ...(to ? { lt: to } : {}) } } : {}),
      ...(q ? { message: { contains: q, mode: 'insensitive' as const } } : {}),
    };
    const [logs, total] = await Promise.all([
      this.prisma.vehicleLog.findMany({ where, orderBy: [{ timestamp: 'desc' }, { id: 'desc' }], take: limit, skip: offset }),
      this.prisma.vehicleLog.count({ where }),
    ]);
    // id は BigInt のため、そのままでは JSON にできないので文字列に変換
    return {
      logs: logs.map((log) => ({
        id: log.id.toString(),
        vehicleId: log.vehicleId,
        level: log.logLevel,
        message: log.message,
        details: log.details,
        timestamp: log.timestamp.toISOString(),
      })),
      total,
    };
  }
}
