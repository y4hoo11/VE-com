// spec/dispatch/create-task.feature のシナリオのテスト（運行管理システムの側で確かめるもの）。
// 外の窓口（HTTP の API・DB）だけを通す（docs/architecture.md の 16.1）。
// 「tanaka」はオペレーター（support の USER_NAMES の OPERATOR）、「suzuki」は管理者（ADMIN）で置き換える
import { expect, test } from 'vitest';
import { TaskStatus } from '@prisma/client';
import { givenSetting, setupScenario, testDb, type ApiClient } from '../../support';

const world = setupScenario();

// Background：使用する地図は demo_map（地点は本物の demo_map のもの。edge_ai/ros2_ws/src/agv_navigation/config/waypoints/demo_map.yaml を、test/support/setupEnv.ts が一時フォルダーに写す）
const DOCK_A = 'Dock-A';
const DOCK_B = 'Dock-B';

async function background(): Promise<ApiClient> {
  await givenSetting('map.active', 'demo_map');
  return world.api.loginAs('OPERATOR');
}

const createTask = (operator: ApiClient, body: Record<string, unknown>) =>
  operator.post<Record<string, unknown>>('/tasks', { title: '部品運搬', startLocation: DOCK_A, targetLocation: DOCK_B, ...body });

test.each([
  ['タイトルが空', { title: '' }, 'タイトルを入力してください'],
  ['予定日時が日時として読めない「来週」', { scheduledAt: '来週' }, '予定日時を日時の形で入力してください'],
  ['自動割り当ての対象に「はい」', { autoAssign: 'はい' }, '自動割り当ての対象かどうかの値が正しくありません'],
])('DISPATCH-132 %sなら、技術の言葉を入れない文で断り、タスクを作らない', async (_label, body, message) => {
  const operator = await background();

  expect(await createTask(operator, body)).toEqual({ status: 400, body: { error: message } });
  expect(await testDb().task.count()).toBe(0);
});

test('DISPATCH-133 タイトルが 50 文字までなら作る', async () => {
  const operator = await background();

  expect((await createTask(operator, { title: 'あ'.repeat(50) })).status).toBe(201);
  const saved = await testDb().task.findMany();
  expect(saved.map((t) => ({ title: t.title, status: t.status }))).toEqual([{ title: 'あ'.repeat(50), status: TaskStatus.PENDING }]);
});

test('DISPATCH-133 タイトルが前後の空白を取って 51 文字以上なら「タイトルは1〜50文字で入力してください」と断り、タスクを作らない', async () => {
  const operator = await background();

  expect(await createTask(operator, { title: 'あ'.repeat(51) })).toEqual({ status: 400, body: { error: 'タイトルは1〜50文字で入力してください' } });
  expect(await testDb().task.count()).toBe(0);
});

test('DISPATCH-133 タイトルの上限は、割り当て待ちのタスクの内容を変えるときも同じで、51 文字なら断り、タイトルは変わらない', async () => {
  const operator = await background();
  const created = await createTask(operator, {});

  const res = await operator.patch(`/tasks/${String(created.body.id)}`, { title: 'あ'.repeat(51) });

  expect(res).toEqual({ status: 400, body: { error: 'タイトルは1〜50文字で入力してください' } });
  expect((await testDb().task.findMany()).map((t) => t.title)).toEqual(['部品運搬']);
});

test.each([
  ['3.7（小数点以下を切り捨てる）', { priority: 3.7 }, 3],
  ['0', { priority: 0 }, 1],
  ['-2', { priority: -2 }, 1],
  ['9', { priority: 9 }, 5],
  ['入れない', {}, 3],
  ['「高」（数でない）', { priority: '高' }, 3],
])('DISPATCH-134 優先度に %s を入れると、%s にそろえて保存する', async (_label, body, priority) => {
  const operator = await background();

  expect((await createTask(operator, body)).status).toBe(201);
  const saved = await testDb().task.findMany();
  expect(saved.map((t) => t.priority)).toEqual([priority]);
});

test('DISPATCH-173 タイトルが空白だけなら「タイトルを入力してください」と断り、タスクを作らない', async () => {
  const operator = await background();

  expect(await createTask(operator, { title: '   ' })).toEqual({ status: 400, body: { error: 'タイトルを入力してください' } });
  expect(await testDb().task.count()).toBe(0);
});

test('DISPATCH-173 タイトルの前後に空白があれば、取って割り当て待ちで保存する', async () => {
  const operator = await background();

  const res = await createTask(operator, { title: '  部品運搬  ' });

  expect(res.status).toBe(201);
  const saved = await testDb().task.findMany();
  expect(saved.map((t) => ({ title: t.title, status: t.status }))).toEqual([{ title: '部品運搬', status: TaskStatus.PENDING }]);
});

test.each([
  ['出発地', { startLocation: 'Dock-Z', targetLocation: DOCK_B }, '出発地「Dock-Z」が地図 demo_map にありません'],
  ['目的地', { startLocation: DOCK_A, targetLocation: 'Dock-Z' }, '目的地「Dock-Z」が地図 demo_map にありません'],
])('DISPATCH-135 使用する地図に無い%sのタスクは、地図に無いと断り、作らない', async (_label, locations, message) => {
  const operator = await background();

  expect(await createTask(operator, locations)).toEqual({ status: 400, body: { error: message } });
  expect(await testDb().task.count()).toBe(0);
});

test('DISPATCH-175 出発地と目的地が同じなら「出発地と目的地が同じです」と断り、タスクを作らない', async () => {
  const operator = await background();

  expect(await createTask(operator, { startLocation: DOCK_A, targetLocation: DOCK_A })).toEqual({ status: 400, body: { error: '出発地と目的地が同じです' } });
  expect(await testDb().task.count()).toBe(0);
});

test('DISPATCH-137 別の利用者を作った人に指定して送られてきても無視し、作った人はログインしている人になる', async () => {
  const operator = await background();
  const suzuki = await world.api.loginAs('ADMIN');

  const res = await createTask(operator, { createdByUserId: suzuki.user!.id });

  expect(res.status).toBe(201);
  const saved = await testDb().task.findUniqueOrThrow({ where: { id: String(res.body.id) } });
  expect(saved.createdByUserId).toBe(operator.user!.id);
  const histories = await testDb().taskHistory.findMany({ where: { taskId: saved.id } });
  expect(histories.map((h) => h.note)).toEqual([`タスクを作りました（操作: ${operator.user!.username}）`]);
});

test('DISPATCH-130 タイトル・地点・優先度を入れてタスクを作ると、割り当て待ちのタスクができ、タスクの履歴に残る', async () => {
  const operator = await background();
  const screen = await world.openScreen(operator);

  const res = await createTask(operator, { priority: 4 });

  expect(res.status).toBe(201);
  const saved = await testDb().task.findMany();
  expect(saved).toHaveLength(1);
  expect(saved[0]).toMatchObject({
    status: TaskStatus.PENDING,
    assignedVehicleId: null,
    title: '部品運搬',
    startLocation: DOCK_A,
    targetLocation: DOCK_B,
    priority: 4,
    scheduledAt: null,
    autoAssign: true,
    createdByUserId: operator.user!.id,
  });
  const histories = await testDb().taskHistory.findMany({ where: { taskId: saved[0].id } });
  expect(histories.map((h) => [h.status, h.note])).toEqual([[TaskStatus.PENDING, `タスクを作りました（操作: ${operator.user!.username}）`]]);
  await screen.waitForEvent('tasks:changed');
});
