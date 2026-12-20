// spec/map/active-map.feature の「車両からの切り替えの知らせを、重さを付けて車両の記録に残す」のシナリオのテスト。
// 外の窓口（MQTT・画面の Socket.IO・DB）だけを通す（docs/architecture.md の 16.1）。
// 車両の代わりに、テストが agv/{id}/map（docs/agv_protocol.md 2-8）を送る。知らせの種類は state の値（保留 PENDING・切り替え済み CHANGED・固定 LOCKED・失敗 FAILED）
//
// 書いていないもの：
//   - MAP-036（理由の無い知らせを日本語で残す）… まだ作り直していない（@ready）。今の動きは下の「（今の動き）」で固定する
import { expect, test } from 'vitest';
import { LogLevel } from '@prisma/client';
import { eventually, givenVehicle, setupScenario, testDb } from '../../support';

const world = setupScenario();

const AGV_01 = 'AGV-01';
const WAREHOUSE = 'warehouse_a';

const logsOf = async (id: string) =>
  (await testDb().vehicleLog.findMany({ where: { vehicleId: id }, orderBy: { id: 'asc' } })).map((l) => ({ level: l.logLevel, message: l.message }));

/** Background：車両 AGV-01 が登録されている（シナリオの Given「待機中である」も、ここで作る） */
const background = () => givenVehicle({ id: AGV_01 });

test.each([
  ['保留', 'PENDING', 'お知らせ', LogLevel.INFO],
  ['切り替え済み', 'CHANGED', 'お知らせ', LogLevel.INFO],
  ['固定', 'LOCKED', '警告', LogLevel.WARN],
  ['失敗', 'FAILED', '異常', LogLevel.ERROR],
] as const)('MAP-013 車両から地図の切り替えの「%s」（%s）が届いたら、%s として車両の記録に残し、開いている全員に知らせる', async (_label, state, _weight, level) => {
  // Given AGV-01 は待機中である
  await background();
  // 運行管理システムを開いている全員（管理者・オペレーター・閲覧者）
  const screens = [];
  for (const role of ['ADMIN', 'OPERATOR', 'VIEWER'] as const) screens.push(await world.openScreen(await world.api.loginAs(role)));

  // When AGV-01 から、地図 warehouse_a への切り替えの「<知らせ>」が、理由「切り替えの理由」付きで届く
  await world.vehicles.publish(AGV_01, 'map', { state, mapId: WAREHOUSE, reason: '切り替えの理由' });

  // Then AGV-01 の記録に、<重さ> として「地図: 切り替えの理由」が残る
  await eventually(async () => expect(await logsOf(AGV_01)).toEqual([{ level, message: '地図: 切り替えの理由' }]));
  // And 記録が増えたことが、運行管理システムを開いている全員に知らされる
  for (const screen of screens) {
    const log = await screen.waitForEvent<Record<string, unknown>>('log:new', (p) => p.vehicleId === AGV_01);
    expect(log).toMatchObject({ vehicleId: AGV_01, level, message: '地図: 切り替えの理由' });
    // 画面は details の state で、お知らせを出すかを決める
    expect(log.details).toEqual({ kind: 'MAP', state, mapId: WAREHOUSE, reason: '切り替えの理由' });
  }
});

test('MAP-037 地図の切り替えについて、車両から知らない種類の知らせが届いたら、車両の記録に残さず、開発者向けの記録に MAP_SWITCH_UNKNOWN を残す', async () => {
  // Given AGV-01 は待機中である
  await background();

  // When AGV-01 から、地図 warehouse_a への切り替えについて、知らない種類（CANCELED）の知らせが届く
  await world.vehicles.publish(AGV_01, 'map', { state: 'CANCELED', mapId: WAREHOUSE });

  // Then 開発者向けの記録に MAP_SWITCH_UNKNOWN（warn。AGV-01・地図 warehouse_a・届いた種類「CANCELED」付き）が残る
  await eventually(() =>
    expect(world.devLog.records()).toContainEqual(
      expect.objectContaining({ level: 'warn', event: 'MAP_SWITCH_UNKNOWN', vehicleId: AGV_01, detail: { mapId: WAREHOUSE, state: 'CANCELED' } }),
    ),
  );
  // And AGV-01 の記録は増えない（開発者向けの記録が残った時点で、この知らせの処理は終わっている）
  expect(await logsOf(AGV_01)).toEqual([]);
});

test('MAP-014 未登録の車両から地図の切り替えの知らせが届いたら、車両の記録に残さず、登録もせず、開発者向けの記録に MAP_SWITCH_FROM_UNKNOWN_VEHICLE を残す', async () => {
  await background();
  // Given 車両 AGV-09 は登録されていない
  expect(await testDb().vehicle.findUnique({ where: { id: 'AGV-09' } })).toBeNull();

  // When AGV-09 から、地図 warehouse_a への切り替えの「切り替え済み」が届く
  await world.vehicles.publish('AGV-09', 'map', { state: 'CHANGED', mapId: WAREHOUSE });

  // Then 開発者向けの記録に MAP_SWITCH_FROM_UNKNOWN_VEHICLE（warn。AGV-09・地図 warehouse_a 付き）が残る
  await eventually(() =>
    expect(world.devLog.records()).toContainEqual(
      expect.objectContaining({ level: 'warn', event: 'MAP_SWITCH_FROM_UNKNOWN_VEHICLE', vehicleId: 'AGV-09', detail: expect.objectContaining({ mapId: WAREHOUSE }) }),
    ),
  );
  // And どの車両の記録も増えない
  expect(await testDb().vehicleLog.count()).toBe(0);
  // And AGV-09 は登録されないままである
  expect(await testDb().vehicle.findUnique({ where: { id: 'AGV-09' } })).toBeNull();
});

test('（今の動き）理由の付いていない知らせは、地図の名前と知らせの種類（英語のコード）を車両の記録に残す', async () => {
  // MAP-036 で、知らせの種類を日本語で書くように作り直す。それまでの今の動きを固定する
  await background();
  await world.vehicles.publish(AGV_01, 'map', { state: 'CHANGED', mapId: WAREHOUSE });
  await eventually(async () => expect(await logsOf(AGV_01)).toEqual([{ level: LogLevel.INFO, message: '地図: 地図 warehouse_a: CHANGED' }]));
});

type Notice = { key: string; level: string; text: string; vehicleId: string | null; always: boolean };

test('MAP-089 車両から地図の切り替えの失敗が届いたら、運行管理システムは管理者全員に知らせる', async () => {
  // Given AGV-01 は demo_map を使っている（Background の車両は demo_map にいる）
  await background();
  // 管理者全員（2人）と、管理者でない人（オペレーター・閲覧者）が、運行管理システムを開いている
  //   「管理者全員」は、ログインしている管理者の端末にだけ送る（2026-12-19 に決まった）
  const admins = [await world.openScreen(await world.api.loginAs('ADMIN', 'kanri_a')), await world.openScreen(await world.api.loginAs('ADMIN', 'kanri_b'))];
  const others = [await world.openScreen(await world.api.loginAs('OPERATOR')), await world.openScreen(await world.api.loginAs('VIEWER'))];

  // When AGV-01 から、地図 warehouse_a への切り替えの「失敗」が届く
  await world.vehicles.publish(AGV_01, 'map', { state: 'FAILED', mapId: WAREHOUSE, reason: '地図のファイルがありません' });

  // Then 管理者全員に「AGV-01 は warehouse_a に切り替えられませんでした」と知らせる
  for (const admin of admins) {
    expect(await admin.waitForEvent<Notice>('notice:new')).toMatchObject({ level: 'ERROR', text: 'AGV-01 は warehouse_a に切り替えられませんでした', vehicleId: AGV_01, always: false });
  }
  // 管理者でない人には知らせない（記録が増えたことは、全員に知らされる。MAP-013）
  for (const other of others) {
    await other.waitForEvent('log:new', (p: { vehicleId?: string }) => p.vehicleId === AGV_01);
    expect(other.eventsNamed('notice:new')).toEqual([]);
  }
});

test('MAP-089 失敗でない知らせ（保留・切り替え済み・固定）では、管理者に知らせない', async () => {
  await background();
  const admin = await world.openScreen(await world.api.loginAs('ADMIN'));
  for (const state of ['PENDING', 'CHANGED', 'LOCKED']) await world.vehicles.publish(AGV_01, 'map', { state, mapId: WAREHOUSE, reason: state });
  await eventually(async () => expect(await logsOf(AGV_01)).toHaveLength(3));
  await admin.waitForEvent('log:new', (p: { message?: string }) => p.message === '地図: LOCKED');
  expect(admin.eventsNamed('notice:new')).toEqual([]);
});
