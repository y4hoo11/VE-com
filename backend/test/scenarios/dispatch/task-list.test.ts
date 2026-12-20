// spec/dispatch/task-list.feature のうち、運行管理システムの側のシナリオのテスト。外の窓口（HTTP の API・MQTT・DB）だけを通す（docs/architecture.md の 16.1）。
// 一覧の頼みは GET /api/tasks。「未完了の一覧」は ?view=active、「終わったものの一覧」は ?view=done、「絞り込みを指定しない一覧」は何も付けない（src/dispatch/application/taskQueries.ts）。
// 「自動割り当てが1回動く」は、オペレーターの「今すぐ割り当て」（POST /api/dispatch/auto/run）で起こす。
// 「詳しい内容」で示す文（「対象（…）」「対象外（人が割り当てる）」）と、一覧の「手動で割り当て」は、画面が一覧の本文から作る。
// 画面の側は frontend/src/features/dispatch/taskListWaiting.test.tsx で確かめる。ここでは、画面がその文を作るもとになる本文（autoAssign・autoDispatchNote）を確かめる
//
// 書いていないもの：
//   - DISPATCH-150・179・180・181・190・152・153（端末の側の一覧）… 画面のテストで確かめる（別の PR が受け持つ）
//   - DISPATCH-184・186（ほかの待ちの理由と、OFF にしたとき）… 別の PR が受け持つ
//   - 「今は 2026-12-03 10:00 である」（DISPATCH-154）… backend の時計は止められないので、予定日時を「今から1時間後」にして同じ場面を作る
import { expect, test } from 'vitest';
import { TaskStatus, VehicleStatus } from '@prisma/client';
import { givenSetting, givenTask, givenVehicle, setupScenario, testDb, type ApiClient } from '../../support';
import type { AutoRunBody } from './races';

const world = setupScenario();

// Background
const MAP_ID = 'demo_map';
const DOCK_A = 'Dock-A';
const DOCK_B = 'Dock-B';

const NOTE_SCHEDULED = '予定日時になったら割り当てます';
const ONE_HOUR_MS = 60 * 60 * 1000;
const ONE_MINUTE_MS = 60 * 1000;

/** GET /api/tasks の本文の1件（確かめに使う項目だけ） */
interface ListedTask {
  id: string;
  title: string;
  status: TaskStatus;
  autoAssign: boolean;
  autoDispatchNote: string | null;
  completedAt: string | null;
}

/** Background：地図 demo_map で、オペレーターがログインしている */
async function background() {
  await givenSetting('map.active', MAP_ID);
  return world.api.loginAs('OPERATOR');
}

async function list(user: ApiClient, query = '') {
  const res = await user.get<ListedTask[]>(`/tasks${query}`);
  expect(res.status).toBe(200);
  return res.body;
}

/**
 * 割り当て待ち・割り当て済み・実行中・完了・失敗・取り消し済みのタスクを1つずつ置く。
 * 作った日時は、並べた順に1分ずつ新しくする（割り当て待ち → 割り当て済み → 実行中 → 完了 → 失敗 → 取り消し済み）
 */
async function givenOneTaskPerStatus() {
  const base = Date.now() - ONE_HOUR_MS;
  await givenVehicle({ id: 'V-ASSIGNED', status: VehicleStatus.RUNNING });
  await givenVehicle({ id: 'V-RUNNING', status: VehicleStatus.RUNNING });
  const rows: { id: string; status: TaskStatus; assignedVehicleId?: string; completedAt?: Date }[] = [
    { id: 'T-PENDING', status: TaskStatus.PENDING },
    { id: 'T-ASSIGNED', status: TaskStatus.ASSIGNED, assignedVehicleId: 'V-ASSIGNED' },
    { id: 'T-IN-PROGRESS', status: TaskStatus.IN_PROGRESS, assignedVehicleId: 'V-RUNNING' },
    { id: 'T-COMPLETED', status: TaskStatus.COMPLETED, completedAt: new Date() },
    { id: 'T-FAILED', status: TaskStatus.FAILED, completedAt: new Date() },
    { id: 'T-CANCELLED', status: TaskStatus.CANCELLED, completedAt: new Date() },
  ];
  for (const [i, row] of rows.entries()) {
    await givenTask({ ...row, startLocation: DOCK_A, targetLocation: DOCK_B, createdAt: new Date(base + i * ONE_MINUTE_MS) });
  }
}

test('DISPATCH-182 運行管理システムが未完了の一覧の頼みを受けると、割り当て待ち・割り当て済み・実行中のタスクを、作った日時の新しい順に返す', async () => {
  const operator = await background();
  // 割り当て待ち → 割り当て済み → 実行中の順に作った（終わったタスクはそのあとに作った）
  await givenOneTaskPerStatus();

  const tasks = await list(operator, '?view=active');

  // 実行中・割り当て済み・割り当て待ちのタスクが、この順に返る。完了・失敗・取り消し済みのタスクは返らない
  expect(tasks.map((t) => t.id)).toEqual(['T-IN-PROGRESS', 'T-ASSIGNED', 'T-PENDING']);
});

test('DISPATCH-151 運行管理システムは、終わったものの一覧の頼みに、終わった日時の新しい順に 100 件まで返す', async () => {
  const operator = await background();
  // 完了・失敗・取り消し済みのタスクが合わせて 120 件あり、終わった日時はすべて違う（i が大きいほど新しく終わった）
  const finishedStatuses = [TaskStatus.COMPLETED, TaskStatus.FAILED, TaskStatus.CANCELLED];
  const base = Date.now() - 200 * ONE_MINUTE_MS;
  const finished = Array.from({ length: 120 }, (_, i) => ({
    id: `F${String(i).padStart(3, '0')}`,
    title: `終わったタスク${i}`,
    status: finishedStatuses[i % finishedStatuses.length],
    completedAt: new Date(base + i * ONE_MINUTE_MS),
  }));
  await testDb().task.createMany({ data: finished });
  // 割り当て待ちのタスクが1つある
  await givenTask({ id: 'T-PENDING', startLocation: DOCK_A, targetLocation: DOCK_B });

  const tasks = await list(operator, '?view=done');

  // 終わった日時の新しい順に、100 件のタスクが返る
  const newest100 = [...finished].reverse().slice(0, 100).map((t) => t.id);
  expect(tasks.map((t) => t.id)).toEqual(newest100);
  // 終わった日時の古い 20 件は返らない
  const oldest20 = finished.slice(0, 20).map((t) => t.id);
  expect(tasks.filter((t) => oldest20.includes(t.id))).toEqual([]);
  // 割り当て待ちのタスクは返らない
  expect(tasks.find((t) => t.id === 'T-PENDING')).toBeUndefined();
});

test('DISPATCH-183 運行管理システムが、絞り込みを指定しない一覧の頼みを受けると、取り消し済みを除いた全部のタスクを、作った日時の新しい順に返す', async () => {
  const operator = await background();
  await givenOneTaskPerStatus();

  const tasks = await list(operator);

  // 割り当て待ち・割り当て済み・実行中・完了・失敗の5つのタスクが、作った日時の新しい順に返る。取り消し済みのタスクは返らない
  expect(tasks.map((t) => t.id)).toEqual(['T-FAILED', 'T-COMPLETED', 'T-IN-PROGRESS', 'T-ASSIGNED', 'T-PENDING']);
});

/** 自動割り当てを1回動かす（「今すぐ割り当て」） */
async function runAutoDispatchOnce(operator: ApiClient) {
  const run = await operator.post<AutoRunBody>('/dispatch/auto/run');
  expect(run.status).toBe(200);
  return run.body;
}

test('DISPATCH-154 予定日時がまだ来ていないタスクには、待ちの理由「予定日時になったら割り当てます」を示す', async () => {
  const operator = await background();
  // 設定「自動割り当て」が ON で、運行管理システムが車両との通信網につながっている（setupScenario がつないでいる）
  await givenSetting('dispatch.auto_enabled', 'ON');
  // 空いている車両がいても、予定日時の前には割り当てない
  await givenVehicle({ id: 'A154' });
  // タイトル「部品運搬」、出発地 Dock-A、目的地 Dock-B、予定日時が1時間後の、自動割り当ての対象のタスクが割り当て待ちである
  await givenTask({ id: 'T154', title: '部品運搬', startLocation: DOCK_A, targetLocation: DOCK_B, autoAssign: true, scheduledAt: new Date(Date.now() + ONE_HOUR_MS) });

  // 自動割り当てが1回動いたあと、タスクの一覧を見る
  const run = await runAutoDispatchOnce(operator);
  const listed = (await list(operator)).find((t) => t.id === 'T154');

  // タスクの一覧で、「部品運搬」の待ちの理由として「予定日時になったら割り当てます」が返る（画面はこれを「対象（予定日時になったら割り当てます）」とも示す）
  expect(run.assigned).toBe(0);
  expect(listed).toMatchObject({ title: '部品運搬', status: TaskStatus.PENDING, autoAssign: true, autoDispatchNote: NOTE_SCHEDULED });
  await world.flushCommands(operator);
  expect(world.vehicles.commandsFor('A154')).toEqual([]);
});

test('DISPATCH-185 自動割り当ての対象外のタスクには、待ちの理由の代わりに「手動で割り当て」と示す', async () => {
  const operator = await background();
  await givenSetting('dispatch.auto_enabled', 'ON');
  await givenVehicle({ id: 'A185' });
  // タイトル「部品運搬」、出発地 Dock-A、目的地 Dock-B の、自動割り当ての対象外のタスクが割り当て待ちである
  await givenTask({ id: 'T185', title: '部品運搬', startLocation: DOCK_A, targetLocation: DOCK_B, autoAssign: false });

  // 自動割り当てが1回動いたあと、タスクの一覧を見る
  const run = await runAutoDispatchOnce(operator);
  const listed = (await list(operator)).find((t) => t.id === 'T185');

  // 一覧の本文で、「部品運搬」は自動割り当ての対象外で、待ちの理由は付かない（画面はこれを「手動で割り当て」「対象外（人が割り当てる）」と示す）
  expect(listed).toMatchObject({ title: '部品運搬', autoAssign: false, autoDispatchNote: null });
  expect(run.waiting).not.toHaveProperty('T185');
  // 「部品運搬」は割り当て待ちのままである
  expect(run.assigned).toBe(0);
  expect((await testDb().task.findUniqueOrThrow({ where: { id: 'T185' } })).status).toBe(TaskStatus.PENDING);
  await world.flushCommands(operator);
  expect(world.vehicles.commandsFor('A185')).toEqual([]);
});
