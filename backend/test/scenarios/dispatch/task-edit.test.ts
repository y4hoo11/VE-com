// spec/dispatch/task-lifecycle.feature の、手で状態を変える（DISPATCH-100〜102）と内容を変える（DISPATCH-110・111）シナリオのテスト。
// 外の窓口（HTTP の API・MQTT・DB）だけを通す（docs/architecture.md の 16.1）。
// 手で完了・失敗にしたあとのこと（DISPATCH-103〜107）は task-lifecycle.test.ts にある
import { expect, test } from 'vitest';
import { TaskStatus, VehicleStatus } from '@prisma/client';
import { givenSetting, givenTask, givenVehicle, setupScenario, testDb } from '../../support';

const world = setupScenario();

const LABEL: Record<TaskStatus, string> = {
  PENDING: '割り当て待ち',
  ASSIGNED: '割り当て済み',
  IN_PROGRESS: '実行中',
  COMPLETED: '完了',
  FAILED: '失敗',
  CANCELLED: '取り消し済み',
};

const historiesOf = async (taskId: string) =>
  (await testDb().taskHistory.findMany({ where: { taskId }, orderBy: { id: 'asc' } })).map((h) => ({ status: h.status, note: h.note }));

/** Given タスクXが <状態> である。割り当て済み・実行中なら、車両Aに割り当てておく */
async function givenTaskX(key: string, status: TaskStatus) {
  const taskId = `X${key}`;
  const assigned = status === TaskStatus.ASSIGNED || status === TaskStatus.IN_PROGRESS;
  if (assigned) await givenVehicle({ id: `A${key}`, status: VehicleStatus.RUNNING });
  await givenTask({
    id: taskId,
    title: 'タスクX',
    status,
    startLocation: 'Dock-A',
    targetLocation: 'Dock-B',
    ...(assigned ? { assignedVehicleId: `A${key}` } : {}),
  });
  return taskId;
}

test('DISPATCH-100 割り当て待ちのタスクの状態を手で変えようとしたら、断る', async () => {
  const taskId = await givenTaskX('100', TaskStatus.PENDING);
  const operator = await world.api.loginAs('OPERATOR');

  // When オペレーターがタスクXの状態を実行中に変える
  const res = await operator.patch(`/tasks/${taskId}`, { status: TaskStatus.IN_PROGRESS });

  // Then 「状態を 割り当て待ち から 実行中 には変更できません」と断られる
  expect(res.status).toBe(409);
  expect(res.body).toMatchObject({ error: '状態を 割り当て待ち から 実行中 には変更できません' });
  expect((await testDb().task.findUniqueOrThrow({ where: { id: taskId } })).status).toBe(TaskStatus.PENDING);
  expect(await historiesOf(taskId)).toEqual([]);
});

test('DISPATCH-101 割り当て済みのタスクは、手で実行中にでき、履歴に操作した人を残す', async () => {
  const taskId = await givenTaskX('101', TaskStatus.ASSIGNED);
  const operator = await world.api.loginAs('OPERATOR', 'tanaka');
  const before = new Date();

  // When オペレーター「tanaka」がタスクXの状態を実行中に変える
  const res = await operator.patch(`/tasks/${taskId}`, { status: TaskStatus.IN_PROGRESS });

  // Then タスクXの状態は実行中になり、開始日時に今の時刻が入る
  expect(res.status).toBe(200);
  const saved = await testDb().task.findUniqueOrThrow({ where: { id: taskId } });
  expect(saved.status).toBe(TaskStatus.IN_PROGRESS);
  expect(saved.startedAt!.getTime()).toBeGreaterThanOrEqual(before.getTime());
  // And タスクの履歴に「状態を 割り当て済み → 実行中 に変えました（操作: tanaka）」が残る
  expect(await historiesOf(taskId)).toEqual([{ status: TaskStatus.IN_PROGRESS, note: '状態を 割り当て済み → 実行中 に変えました（操作: tanaka）' }]);
});

test('DISPATCH-101 開始日時がもう入っていれば、手で実行中にしても変えない', async () => {
  const startedAt = new Date('2026-12-01T09:00:00+09:00');
  await givenVehicle({ id: 'A101-started', status: VehicleStatus.RUNNING });
  await givenTask({ id: 'X101-started', status: TaskStatus.ASSIGNED, assignedVehicleId: 'A101-started', startedAt });
  const operator = await world.api.loginAs('OPERATOR', 'tanaka');

  const res = await operator.patch('/tasks/X101-started', { status: TaskStatus.IN_PROGRESS });

  expect(res.status).toBe(200);
  expect(await testDb().task.findUniqueOrThrow({ where: { id: 'X101-started' } })).toMatchObject({ status: TaskStatus.IN_PROGRESS, startedAt });
});

test.each([
  { now: TaskStatus.ASSIGNED, to: TaskStatus.COMPLETED },
  { now: TaskStatus.IN_PROGRESS, to: TaskStatus.ASSIGNED },
  { now: TaskStatus.COMPLETED, to: TaskStatus.IN_PROGRESS },
  { now: TaskStatus.FAILED, to: TaskStatus.COMPLETED },
  { now: TaskStatus.CANCELLED, to: TaskStatus.PENDING },
])('DISPATCH-102 $now のタスクを $to に手で変えようとしたら、断り、状態は変わらない', async ({ now, to }) => {
  const taskId = await givenTaskX(`102-${now}`, now);
  const operator = await world.api.loginAs('OPERATOR');

  // When オペレーターがタスクXの状態を <行き先> に変える
  const res = await operator.patch(`/tasks/${taskId}`, { status: to });

  // Then 「状態を <今> から <行き先> には変更できません」と断られ、タスクXは<今>のままである
  expect(res.status).toBe(409);
  expect(res.body).toMatchObject({ error: `状態を ${LABEL[now]} から ${LABEL[to]} には変更できません` });
  expect((await testDb().task.findUniqueOrThrow({ where: { id: taskId } })).status).toBe(now);
  expect(await historiesOf(taskId)).toEqual([]);
  // 割り当て済み・実行中のタスクの車両には、中止の命令を送らない
  await world.flushCommands(operator);
  expect(world.vehicles.commandsFor(`A102-${now}`)).toEqual([]);
});

test('DISPATCH-110 割り当て待ちのタスクは内容を変えられ、すぐに自動割り当てを試す', async () => {
  // 見回り（テストの中では1時間）を待たずに自動割り当てが走ったかを、車両Aに割り当ての命令が届くかで見る
  await givenSetting('dispatch.auto_enabled', 'ON');
  await givenVehicle({ id: 'A110' });
  await givenTask({ id: 'X110', title: 'タスクX', startLocation: 'Dock-A', targetLocation: 'Dock-B', priority: 3 });
  const operator = await world.api.loginAs('OPERATOR', 'tanaka');

  // When オペレーター「tanaka」がタスクXの優先度と目的地を変える
  const res = await operator.patch('/tasks/X110', { priority: 5, targetLocation: 'Station-1' });

  // Then タスクXの内容が変わり、状態は割り当て待ちのままである（変えた時点。そのあと自動割り当てが割り当てる）
  expect(res.status).toBe(200);
  expect(res.body).toMatchObject({ status: TaskStatus.PENDING, priority: 5, targetLocation: 'Station-1', title: 'タスクX', startLocation: 'Dock-A' });
  // And タスクの履歴に「タスクの内容を変えました：優先度・目的地（操作: tanaka）」が残る
  expect((await historiesOf('X110'))[0]).toEqual({ status: TaskStatus.PENDING, note: 'タスクの内容を変えました：優先度・目的地（操作: tanaka）' });
  // And 見回りを待たずに自動割り当てが走る
  await world.vehicles.waitForCommand('A110', (c) => c.type === 'TASK_ASSIGN' && c.taskId === 'X110');
});

test('DISPATCH-110 画面のように全部の項目を送っても、履歴には変えた項目だけが残る', async () => {
  await givenTask({ id: 'X110b', title: 'タスクX', startLocation: 'Dock-A', targetLocation: 'Dock-B', priority: 3, scheduledAt: new Date('2026-12-19T01:00:00Z') });
  const before = await testDb().task.findUniqueOrThrow({ where: { id: 'X110b' } });
  const operator = await world.api.loginAs('OPERATOR', 'tanaka');

  // When オペレーター「tanaka」が編集の画面で優先度と目的地を変えて保存する（画面は変えていない項目も送る）
  const res = await operator.patch('/tasks/X110b', {
    title: 'タスクX',
    priority: 5,
    startLocation: 'Dock-A',
    targetLocation: 'Station-1',
    scheduledAt: before.scheduledAt?.toISOString() ?? null,
    autoAssign: before.autoAssign,
  });

  // Then タスクの履歴に「タスクの内容を変えました：優先度・目的地（操作: tanaka）」が残る
  expect(res.status).toBe(200);
  expect((await historiesOf('X110b'))[0]).toEqual({ status: TaskStatus.PENDING, note: 'タスクの内容を変えました：優先度・目的地（操作: tanaka）' });
});

test('DISPATCH-110 何も変えずに保存したら、履歴を残さない', async () => {
  await givenTask({ id: 'X110c', title: 'タスクX', startLocation: 'Dock-A', targetLocation: 'Dock-B', priority: 3 });
  const operator = await world.api.loginAs('OPERATOR', 'tanaka');

  const res = await operator.patch('/tasks/X110c', { title: 'タスクX', priority: 3, startLocation: 'Dock-A', targetLocation: 'Dock-B' });

  expect(res.status).toBe(200);
  expect(await historiesOf('X110c')).toEqual([]);
});

test.each([TaskStatus.ASSIGNED, TaskStatus.IN_PROGRESS, TaskStatus.COMPLETED, TaskStatus.FAILED, TaskStatus.CANCELLED])(
  'DISPATCH-111 %s のタスクの内容を変えようとしたら、断り、内容は変わらない',
  async (status) => {
    const taskId = await givenTaskX(`111-${status}`, status);
    const operator = await world.api.loginAs('OPERATOR');

    // When オペレーターがタスクXのタイトルを変える
    const res = await operator.patch(`/tasks/${taskId}`, { title: '新しいタイトル' });

    // Then 「配車済みのタスクは内容を編集できません」と断られる
    expect(res.status).toBe(409);
    expect(res.body).toEqual({ error: '配車済みのタスクは内容を編集できません' });
    expect(await testDb().task.findUniqueOrThrow({ where: { id: taskId } })).toMatchObject({ title: 'タスクX', status });
    expect(await historiesOf(taskId)).toEqual([]);
  },
);
