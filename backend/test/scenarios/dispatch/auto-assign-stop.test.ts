// spec/dispatch/auto-assign-stop.feature のシナリオのテスト。外の窓口（HTTP の API・MQTT・DB）だけを通す（docs/architecture.md の 16.1）
// spec/dispatch/task-list.feature の DISPATCH-184（待ちの理由の3種類）も、通信網を切る道具を使うのでここに置く
import { expect, test } from 'vitest';
import { TaskStatus, VehicleStatus } from '@prisma/client';
import { givenSetting, givenTask, givenVehicle, setupScenario, testDb, type ApiClient } from '../../support';
import type { AutoRunBody } from './races';

// 「運行管理システムが車両との通信網につながっていない」は、運行管理システムとブローカーの接続だけを切って作る（test/support/brokerLink.ts）
const world = setupScenario({ brokerLink: true });

// Background
const BATT_MIN_PCT = 20;
const BATT_WARN_PCT = 30;
const MAP_ID = 'demo_map';
const DOCK_A = 'Dock-A';
const DOCK_B = 'Dock-B';

async function background() {
  await givenSetting('ops.batt_min', String(BATT_MIN_PCT));
  await givenSetting('ops.batt_warn', String(BATT_WARN_PCT));
  await givenSetting('map.active', MAP_ID);
  return world.api.loginAs('OPERATOR');
}

async function noteOf(operator: ApiClient, taskId: string) {
  const res = await operator.get<{ id: string; autoDispatchNote: string | null }[]>('/tasks');
  return res.body.find((t) => t.id === taskId)?.autoDispatchNote;
}

const NOTE_BROKER_DISCONNECTED = '車両との通信網につながっていないため待っています';

test('DISPATCH-012 運行管理システムが車両との通信網につながっていないときは、どのタスクも割り当てない', async () => {
  const operator = await background();
  // Given 設定「自動割り当て」が ON である
  await givenSetting('dispatch.auto_enabled', 'ON');
  // And 運行管理システムが車両との通信網につながっていない
  await world.brokerLink.cut();
  // And 空いている車両Aがいる
  await givenVehicle({ id: 'A012' });

  // When 出発地 Dock-A のタスクができる
  const created = await operator.post<{ id: string }>('/tasks', { title: 'タスクX', startLocation: DOCK_A, targetLocation: DOCK_B });
  expect(created.status).toBe(201);
  // 作ったときの割り当てが終わるのを待つ（「今すぐ割り当て」は、走っている分が終わってから1回走る）
  const run = await operator.post<AutoRunBody>('/dispatch/auto/run');
  expect(run.body).toMatchObject({ enabled: true, assigned: 0, waiting: { [created.body.id]: NOTE_BROKER_DISCONNECTED } });

  // Then タスクは割り当て待ちのままで、待ちの理由は「車両との通信網につながっていないため待っています」になる
  expect((await testDb().task.findUniqueOrThrow({ where: { id: created.body.id } })).status).toBe(TaskStatus.PENDING);
  expect(await noteOf(operator, created.body.id)).toBe(NOTE_BROKER_DISCONNECTED);
  // 車両Aは空いたままで、つながり直したあとも割り当ての命令は届かない（切れているあいだに送った命令は、つながり直したときに送られる）
  expect((await testDb().vehicle.findUniqueOrThrow({ where: { id: 'A012' } })).status).toBe(VehicleStatus.IDLE);
  await world.brokerLink.restore();
  await world.flushCommands(operator);
  expect(world.vehicles.commandsFor('A012')).toEqual([]);
});

test.each([
  {
    label: '目的地が地図に無い',
    target: 'Dock-Z',
    given: async () => undefined, // 地図 demo_map に地点 Dock-Z は無く、運行管理システムは車両との通信網につながっている
    reason: '目的地「Dock-Z」が地図 demo_map にありません',
  },
  {
    label: '空いている車両が無い',
    target: DOCK_B,
    // 登録されている車両は AGV-01 だけで、AGV-01 は通信断であり、運行管理システムは車両との通信網につながっている
    given: async () => void (await givenVehicle({ id: 'AGV-01', status: VehicleStatus.OFFLINE })),
    reason: '空いている車両がありません',
  },
  {
    label: '車両との通信網につながっていない',
    target: DOCK_B,
    given: () => world.brokerLink.cut(),
    reason: NOTE_BROKER_DISCONNECTED,
  },
])('DISPATCH-184 $label なら、待ちの理由「$reason」を示す', async ({ target, given, reason }) => {
  // spec/dispatch/task-list.feature の Background：使用する地図は demo_map、オペレーター「tanaka」がログインしている
  await givenSetting('map.active', MAP_ID);
  const tanaka = await world.api.loginAs('OPERATOR', 'tanaka');
  // Given 設定「自動割り当て」が ON である
  await givenSetting('dispatch.auto_enabled', 'ON');
  // And タイトル「部品運搬」、出発地 Dock-A、目的地 <目的地>、予定日時なしの、自動割り当ての対象のタスクが割り当て待ちである
  //（目的地が地図に無いタスクは API では作れないので、DB に置く）
  await givenTask({ id: 'X184', title: '部品運搬', startLocation: DOCK_A, targetLocation: target, scheduledAt: null, autoAssign: true });
  // And <前提>
  await given();

  // When 自動割り当てが1回動いたあと、「tanaka」がタスクの一覧を見る
  const run = await tanaka.post<AutoRunBody>('/dispatch/auto/run');
  expect(run.body).toMatchObject({ enabled: true, assigned: 0 });
  const list = await tanaka.get<{ id: string; title: string; status: string; autoDispatchNote: string | null }[]>('/tasks');

  // Then 「部品運搬」の待ちの理由として「<理由>」が示される
  expect(list.body.find((t) => t.title === '部品運搬')).toMatchObject({ status: TaskStatus.PENDING, autoDispatchNote: reason });
});

test('DISPATCH-013 設定「自動割り当て」が OFF なら割り当てない', async () => {
  const operator = await background();
  await givenSetting('dispatch.auto_enabled', 'OFF');
  await givenVehicle({ id: 'A013' });

  // When 出発地 Dock-A のタスクができる
  const created = await operator.post<{ id: string }>('/tasks', { title: 'タスクX', startLocation: DOCK_A, targetLocation: DOCK_B });
  expect(created.status).toBe(201);
  // 作ったときの割り当てが終わるのを待つ（「今すぐ割り当て」は、走っている分が終わってから1回走る）。OFF なので何も割り当てない
  const run = await operator.post<AutoRunBody>('/dispatch/auto/run');
  expect(run.body).toMatchObject({ enabled: false, assigned: 0, waiting: {} });

  // タスクは割り当て待ちのままで、待ちの理由は出ない
  expect((await testDb().task.findUniqueOrThrow({ where: { id: created.body.id } })).status).toBe(TaskStatus.PENDING);
  expect(await noteOf(operator, created.body.id)).toBeNull();
  await world.flushCommands(operator);
  expect(world.vehicles.commandsFor('A013')).toEqual([]);
});

test('DISPATCH-014 設定「自動割り当て」を一度も保存していなければ、割り当てない', async () => {
  const operator = await background();
  // 設定「自動割り当て」は一度も保存していない（テストごとに DB を空にしている）
  expect(await testDb().systemSetting.findUnique({ where: { key: 'dispatch.auto_enabled' } })).toBeNull();
  await givenVehicle({ id: 'A014' });
  await givenTask({ id: 'X014', startLocation: DOCK_A, targetLocation: DOCK_B });

  // When 自動割り当てが走る
  const run = await operator.post<AutoRunBody>('/dispatch/auto/run');

  // 自動割り当ては OFF として扱われ、何も割り当てない
  expect(run.status).toBe(200);
  expect(run.body).toMatchObject({ enabled: false, assigned: 0 });
  expect((await operator.get<{ enabled: boolean }>('/dispatch/auto')).body.enabled).toBe(false);
  expect((await testDb().task.findUniqueOrThrow({ where: { id: 'X014' } })).status).toBe(TaskStatus.PENDING);
  await world.flushCommands(operator);
  expect(world.vehicles.commandsFor('A014')).toEqual([]);
});
