// spec/dispatch/create-task.feature のシナリオのテスト（運行管理システムの側で確かめるもの）。
// 外の窓口（HTTP の API・DB）だけを通す（docs/architecture.md の 16.1）。
// 「tanaka」はオペレーター（support の USER_NAMES の OPERATOR）、「suzuki」は管理者（ADMIN）で置き換える
import { expect, test } from 'vitest';
import { TaskStatus } from '@prisma/client';
import { givenSetting, setupScenario, testDb, type ApiClient } from '../../support';

const world = setupScenario();

// Background：使用する地図は demo_map（地点は本物の demo_map のもの。edge_ai/ros2_ws/src/agv_navigation/config/waypoints.yaml を、test/support/setupEnv.ts が demo_map のためのファイルとして置く）
const DOCK_A = 'Dock-A';
const DOCK_B = 'Dock-B';

async function background(): Promise<ApiClient> {
  await givenSetting('map.active', 'demo_map');
  return world.api.loginAs('OPERATOR');
}

const createTask = (operator: ApiClient, body: Record<string, unknown>) =>
  operator.post<Record<string, unknown>>('/tasks', { title: '部品運搬', startLocation: DOCK_A, targetLocation: DOCK_B, ...body });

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
  expect(histories.map((h) => h.note)).toEqual([`タスクが作成されました (ユーザーID: ${operator.user!.id})`]);
});
