// settings/outbound/prismaSettings.ts
// 設定と承認のポート（settings/application/ports.ts）の Prisma での実装。system_settings・setting_change_requests・setting_change_reviews を読み書きする。
// 設定項目ごとの DB のキー（system_settings の key）はここに置く（項目の一覧そのものは domain の settings/settingItems.ts）
import { Prisma, SettingCategory, type PrismaClient } from '@prisma/client';
import { OPEN_CHANGE_REQUEST_STATUSES, SETTING_KEYS, settingItem, type SettingKey, type StoredSettings } from '@ve-con/domain';
import type { Approvers, ChangeRequestRecord, ChangeRequests, NewChangeRequest, SettingsRepositories, SettingsStore } from '../application/ports';

/** system_settings のキー */
export const SETTING_DB_KEYS: Record<SettingKey, string> = {
  logRetention: 'ops.log_retention_days',
  battWarn: 'ops.batt_warn',
  battMin: 'ops.batt_min',
  hours: 'ops.operating_hours',
  waypoints: 'map.waypoints_change',
  maxSpeed: 'agv.max_speed_mps', // m/s（2026-12-07 に km/h から変えた。km/h の値が残る agv.max_speed_kmh と、さらに前の agv.max_speed は使わない）
  obstacle: 'agv.obstacle_distance',
  keepout: 'map.keepout_zones',
  map: 'map.active',
  autoDispatch: 'dispatch.auto_enabled', // 値は ON / OFF
};

const withReviews = { reviews: { orderBy: { createdAt: 'asc' } } } satisfies Prisma.SettingChangeRequestInclude;

type Client = PrismaClient | Prisma.TransactionClient;

export class PrismaSettingsStore implements SettingsStore {
  constructor(private readonly prisma: PrismaClient) {}

  async readStored(): Promise<StoredSettings> {
    const rows = await this.prisma.systemSetting.findMany({ where: { key: { in: Object.values(SETTING_DB_KEYS) } } });
    const out: StoredSettings = {};
    for (const k of SETTING_KEYS) {
      const row = rows.find((r) => r.key === SETTING_DB_KEYS[k]);
      if (row) out[k] = row.value;
    }
    return out;
  }
}

function createData(data: NewChangeRequest): Prisma.SettingChangeRequestUncheckedCreateInput {
  return {
    settingKey: data.settingKey,
    settingLabel: data.settingLabel,
    rank: data.rank,
    currentValue: data.currentValue,
    requestedValue: data.requestedValue,
    reason: data.reason,
    effect: data.effect,
    safetyRule: data.safetyRule,
    pledgedAt: data.pledgedAt,
    pledges: data.pledges,
    requestedByUserId: data.requestedByUserId,
    requestedByName: data.requestedByName,
    ...(data.applied
      ? {
          status: 'APPLIED',
          direct: data.applied.direct,
          appliedValue: data.applied.appliedValue,
          appliedByName: data.applied.appliedByName,
          signature: data.applied.signature,
          appliedAt: data.applied.appliedAt,
        }
      : {}),
  };
}

const createRequest = (db: Client, data: NewChangeRequest): Promise<ChangeRequestRecord> =>
  db.settingChangeRequest.create({ data: createData(data), include: withReviews });

export class PrismaChangeRequests implements ChangeRequests {
  constructor(private readonly prisma: PrismaClient) {}

  list(filter: { requestedBy?: string; limit: number }): Promise<ChangeRequestRecord[]> {
    return this.prisma.settingChangeRequest.findMany({
      where: filter.requestedBy !== undefined ? { requestedByUserId: filter.requestedBy } : {},
      include: withReviews,
      orderBy: { createdAt: 'desc' },
      take: filter.limit,
    });
  }

  find(id: string): Promise<ChangeRequestRecord | null> {
    return this.prisma.settingChangeRequest.findUnique({ where: { id }, include: withReviews });
  }

  async hasOpen(key: SettingKey): Promise<boolean> {
    const open = await this.prisma.settingChangeRequest.findFirst({ where: { settingKey: key, status: { in: [...OPEN_CHANGE_REQUEST_STATUSES] } } });
    return open !== null;
  }

  create(data: NewChangeRequest): Promise<ChangeRequestRecord> {
    return createRequest(this.prisma, data);
  }

  async addReview(
    id: string,
    review: { userId: string; reviewerName: string; decision: 'APPROVE' | 'REJECT'; comment: string | null },
    status: ChangeRequestRecord['status'],
  ): Promise<void> {
    await this.prisma.$transaction([
      this.prisma.settingChangeReview.create({ data: { requestId: id, ...review } }),
      this.prisma.settingChangeRequest.update({ where: { id }, data: { status } }),
    ]);
  }

  async withdraw(id: string, at: Date): Promise<void> {
    await this.prisma.settingChangeRequest.update({ where: { id }, data: { status: 'WITHDRAWN', withdrawnAt: at } });
  }
}

/** 申請を審査できる人（users の表の役割が ADMIN の利用者）を数える */
export class PrismaApprovers implements Approvers {
  constructor(private readonly prisma: PrismaClient) {}

  countAdminsExcept(userId: string): Promise<number> {
    return this.prisma.user.count({ where: { role: 'ADMIN', id: { not: userId } } });
  }
}

/** トランザクションの中のリポジトリ（PrismaUnitOfWork に渡す） */
export function settingsRepositories(tx: Prisma.TransactionClient): SettingsRepositories {
  return {
    async writeSetting(key, value, userId) {
      const dbKey = SETTING_DB_KEYS[key];
      await tx.systemSetting.upsert({
        where: { key: dbKey },
        update: { value, updatedByUserId: userId },
        create: {
          key: dbKey,
          value,
          category: key.startsWith('log') ? SettingCategory.SYSTEM : SettingCategory.AGV,
          description: settingItem(key).label,
          updatedByUserId: userId,
        },
      });
    },
    async markApplied(id, applied) {
      await tx.settingChangeRequest.update({ where: { id }, data: { status: 'APPLIED', ...applied } });
    },
    createChangeRequest: (data) => createRequest(tx, data),
  };
}
