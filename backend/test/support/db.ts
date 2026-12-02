// テスト用の DB（globalSetup.ts が立てた使い捨ての PostgreSQL）。毎回空にする・前提のデータを作る。
// backend とは別の接続（PrismaClient）を使う。backend の中の部品には触れない
import { Prisma, PrismaClient, VehicleStatus } from '@prisma/client';
import { inject } from 'vitest';

let client: PrismaClient | null = null;

/** テスト用の DB。前提のデータを作るのと、結果を確かめるのに使う */
export function testDb(): PrismaClient {
  client ??= new PrismaClient({ datasourceUrl: inject('testDatabaseUrl') });
  return client;
}

export async function closeTestDb() {
  await client?.$disconnect();
  client = null;
}

/** 全部のテーブルを空にする（マイグレーションの記録は残す） */
export async function resetDb() {
  const db = testDb();
  const rows = await db.$queryRaw<{ tablename: string }[]>`
    SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'`;
  if (rows.length === 0) return;
  const tables = rows.map((r) => `"public"."${r.tablename}"`).join(', ');
  // 前のテストが起こした非同期の書き込み（画面を閉じたあとの手動操縦の終了の記録など）と重なると、
  // TRUNCATE が全部のテーブルを順にロックする間に、PostgreSQL がデッドロックとして片方を止めることがある（40P01）。
  // TRUNCATE の側が止められたときは、もう一度空にする（backend の側が止められたときは、その書き込みが取り消されるだけ）
  for (let attempt = 1; ; attempt++) {
    try {
      await db.$executeRawUnsafe(`TRUNCATE TABLE ${tables} RESTART IDENTITY CASCADE`);
      return;
    } catch (e) {
      const deadlock = e instanceof Prisma.PrismaClientKnownRequestError && /40P01|deadlock detected/.test(e.message);
      if (!deadlock || attempt >= 5) throw e;
    }
  }
}

/**
 * 車両を作る。名前・電池・最後の telemetry（今）・今いる地図（demo_map）は省略できる。
 * 最後の telemetry を今にしておかないと、backend のオフライン検知（5秒）がすぐ OFFLINE にする
 */
export function givenVehicle(data: Partial<Prisma.VehicleUncheckedCreateInput> & { id: string }) {
  return testDb().vehicle.create({
    data: { name: `車両${data.id}`, status: VehicleStatus.IDLE, batteryLevel: 80, lastHeartbeat: new Date(), currentMapId: 'demo_map', ...data },
  });
}

/** タスクを作る。名前は省略できる。割り当て済み・実行中にするときは assignedVehicleId も渡す */
export function givenTask(data: Partial<Prisma.TaskUncheckedCreateInput> & { id: string }) {
  return testDb().task.create({ data: { title: `タスク${data.id}`, ...data } });
}

/** 設定（system_settings）を入れる。例：givenSetting('dispatch.auto_enabled', 'ON') */
export function givenSetting(key: string, value: string) {
  return testDb().systemSetting.upsert({ where: { key }, update: { value }, create: { key, value } });
}
