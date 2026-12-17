// settings/outbound/prismaSettings.ts
// 設定と承認のポート（settings/application/ports.ts）の Prisma での実装。system_settings・setting_change_requests・setting_change_reviews を読み書きする。
// 設定項目ごとの DB のキー（system_settings の key）はここに置く（項目の一覧そのものは domain の settings/settingItems.ts）
import { Prisma, SettingCategory, type PrismaClient } from '@prisma/client';
import { OPEN_CHANGE_REQUEST_STATUSES, SETTING_KEYS, settingItem, type SettingKey, type StoredSettings } from '@ve-con/domain';
import type { Approvers, ChangeRequestRecord, ChangeRequests, NewChangeRequest, Recipients, SettingChange, SettingChanges, SettingNoticeRecord, SettingNotices, SettingsRepositories, SettingsStore } from '../application/ports';

/** system_settings のキー */
export const SETTING_DB_KEYS: Record<SettingKey, string> = {
  logRetention: 'ops.log_retention_days',
  loginHours: 'auth.login_hours', // 時間（SETTINGS-104）
  battWarn: 'ops.batt_warn',
  battMin: 'ops.batt_min',
  hours: 'ops.operating_hours',
  maxSpeed: 'agv.max_speed_mps', // m/s（2026-12-07 に km/h から変えた。km/h の値が残る agv.max_speed_kmh と、さらに前の agv.max_speed は使わない）
  obstacle: 'agv.obstacle_distance',
  keepout: 'map.keepout_zones',
  map: 'map.active',
  autoDispatch: 'dispatch.auto_enabled', // 値は ON / OFF
};

const withReviews = { reviews: { orderBy: { createdAt: 'asc' } } } satisfies Prisma.SettingChangeRequestInclude;

type Client = PrismaClient | Prisma.TransactionClient;

async function readStored(db: Client): Promise<StoredSettings> {
  const rows = await db.systemSetting.findMany({ where: { key: { in: Object.values(SETTING_DB_KEYS) } } });
  const out: StoredSettings = {};
  for (const k of SETTING_KEYS) {
    const row = rows.find((r) => r.key === SETTING_DB_KEYS[k]);
    if (row) out[k] = row.value;
  }
  return out;
}

export class PrismaSettingsStore implements SettingsStore, SettingChanges {
  constructor(private readonly prisma: PrismaClient) {}

  readStored(): Promise<StoredSettings> {
    return readStored(this.prisma);
  }

  /** 最後に変えた人は、system_settings に残した利用者の今の名前（利用者が消されていれば null）。日時は行を最後に書いた日時 */
  async readChanges(): Promise<Partial<Record<SettingKey, SettingChange>>> {
    const rows = await this.prisma.systemSetting.findMany({
      where: { key: { in: Object.values(SETTING_DB_KEYS) } },
      select: { key: true, updatedAt: true, updatedByUser: { select: { username: true } } },
    });
    const out: Partial<Record<SettingKey, SettingChange>> = {};
    for (const k of SETTING_KEYS) {
      const row = rows.find((r) => r.key === SETTING_DB_KEYS[k]);
      if (row) out[k] = { byName: row.updatedByUser?.username ?? null, at: row.updatedAt };
    }
    return out;
  }
}

/**
 * 項目のロックの名前。電池の2つは互いの値で決まりを確かめるので、同じ名前にする。
 * system_settings の行は、まだ無いこと（初めて変えるとき）があるので、行ではなく、名前でロックする（PostgreSQL の advisory lock）
 */
const lockName = (key: SettingKey): string => (key === 'battWarn' || key === 'battMin' ? 'settings:battery' : `settings:${key}`);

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

  listOpen(): Promise<ChangeRequestRecord[]> {
    return this.prisma.settingChangeRequest.findMany({ where: { status: { in: [...OPEN_CHANGE_REQUEST_STATUSES] } }, include: withReviews, orderBy: { createdAt: 'desc' } });
  }
}

const withRequest = { request: { include: withReviews } } satisfies Prisma.SettingNoticeInclude;

/** 申請のお知らせ（setting_notices）を読む・読んだ印を付ける */
export class PrismaSettingNotices implements SettingNotices {
  constructor(private readonly prisma: PrismaClient) {}

  listUnread(userId: string, since: Date): Promise<SettingNoticeRecord[]> {
    return this.prisma.settingNotice.findMany({ where: { userId, readAt: null, createdAt: { gt: since } }, include: withRequest, orderBy: { createdAt: 'desc' } });
  }

  async markRead(userId: string, ids: readonly string[], at: Date): Promise<void> {
    await this.prisma.settingNotice.updateMany({ where: { userId, id: { in: [...ids] }, readAt: null }, data: { readAt: at } });
  }
}

/** 知らせる相手（users の表） */
export class PrismaRecipients implements Recipients {
  constructor(private readonly prisma: PrismaClient) {}

  async adminsExcept(userId: string): Promise<string[]> {
    return (await this.prisma.user.findMany({ where: { role: 'ADMIN', id: { not: userId } }, select: { id: true } })).map((u) => u.id);
  }

  async everyoneExcept(userId: string): Promise<string[]> {
    return (await this.prisma.user.findMany({ where: { id: { not: userId } }, select: { id: true } })).map((u) => u.id);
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
    readStored: () => readStored(tx),
    async lockSetting(key) {
      // トランザクションが終わると外れる。ほかの advisory lock と名前がぶつからないよう、名前を hashtext で数にする
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${lockName(key)}))`;
    },
    async lockRequest(id) {
      await tx.$queryRaw`SELECT id FROM setting_change_requests WHERE id = ${id} FOR UPDATE`;
      return tx.settingChangeRequest.findUnique({ where: { id }, include: withReviews });
    },
    async hasOpen(key) {
      const open = await tx.settingChangeRequest.findFirst({ where: { settingKey: key, status: { in: [...OPEN_CHANGE_REQUEST_STATUSES] } } });
      return open !== null;
    },
    async addReview(id, review, status) {
      await tx.settingChangeReview.create({ data: { requestId: id, ...review } });
      await tx.settingChangeRequest.update({ where: { id }, data: { status } });
    },
    async withdraw(id, at) {
      await tx.settingChangeRequest.update({ where: { id }, data: { status: 'WITHDRAWN', withdrawnAt: at } });
    },
    async writeSetting(key, value, userId) {
      const dbKey = SETTING_DB_KEYS[key];
      await tx.systemSetting.upsert({
        where: { key: dbKey },
        update: { value, updatedByUserId: userId },
        create: {
          key: dbKey,
          value,
          category: key === 'logRetention' || key === 'loginHours' ? SettingCategory.SYSTEM : SettingCategory.AGV,
          description: settingItem(key).label,
          updatedByUserId: userId,
        },
      });
    },
    async markApplied(id, applied) {
      await tx.settingChangeRequest.update({ where: { id }, data: { status: 'APPLIED', ...applied } });
    },
    createChangeRequest: (data) => createRequest(tx, data),
    async createNotices(kind, requestId, userIds, cleanBefore) {
      await tx.settingNotice.deleteMany({ where: { createdAt: { lt: cleanBefore } } });
      const created: SettingNoticeRecord[] = [];
      for (const userId of userIds) created.push(await tx.settingNotice.create({ data: { userId, kind, requestId }, include: withRequest }));
      return created;
    },
  };
}
