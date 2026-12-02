// spec/dispatch/reissue-task.feature のシナリオのテスト。外の窓口（HTTP の API・MQTT・DB）だけを通す（docs/architecture.md の 16.1）
import { expect, test } from 'vitest';
import { TaskStatus } from '@prisma/client';
import { givenSetting, givenTask, givenVehicle, lockRow, setupScenario, testDb, waitForLockWaiters } from '../../support';
import { SQL } from './races';

const world = setupScenario();

const TITLE = '部品運搬';
const START = 'Dock-A';
const TARGET = 'Dock-B';
const PRIORITY = 4;
const SCHEDULED_AT = new Date('2026-12-10T09:00:00+09:00');
const ERROR_NOT_REISSUABLE = '失敗・取り消し済みのタスクだけ再発行できます';
const ERROR_ALREADY_REISSUED = 'このタスクはもう再発行しました';
const ERROR_NOT_FOUND = 'タスクが見つかりません';
const ERROR_FORBIDDEN = 'この操作を行う権限がありません';

/** タスクX（タイトル「部品運搬」、出発地 Dock-A、目的地 Dock-B、優先度 4、予定日時 2026-12-10 09:00、自動割り当ての対象） */
function givenTaskX(id: string, status: TaskStatus, over: Partial<Parameters<typeof givenTask>[0]> = {}) {
  return givenTask({
    id,
    title: TITLE,
    status,
    startLocation: START,
    targetLocation: TARGET,
    priority: PRIORITY,
    scheduledAt: SCHEDULED_AT,
    autoAssign: true,
    ...over,
  });
}

test.each([
  ['失敗', TaskStatus.FAILED],
  ['取り消し済み', TaskStatus.CANCELLED],
])('DISPATCH-120 %s のタスクを再発行すると、同じ中身の新しいタスクを割り当て待ちで作る', async (_label, status) => {
  const taskX = `X120-${status}`;
  await givenTaskX(taskX, status);
  const before = await testDb().task.findUniqueOrThrow({ where: { id: taskX } });
  const operator = await world.api.loginAs('OPERATOR');

  const res = await operator.post<{ id: string }>(`/tasks/${taskX}/reissue`);

  // 新しいタスクYができ、状態は割り当て待ちで、担当車両はいない
  expect(res.status).toBe(201);
  const y = await testDb().task.findUniqueOrThrow({ where: { id: res.body.id }, include: { histories: true } });
  expect(y.id).not.toBe(taskX);
  expect(y).toMatchObject({ status: TaskStatus.PENDING, assignedVehicleId: null });
  // タスクYのタイトル・出発地・目的地・優先度・予定日時・自動割り当ての対象は、タスクXと同じである
  expect(y).toMatchObject({ title: TITLE, startLocation: START, targetLocation: TARGET, priority: PRIORITY, scheduledAt: SCHEDULED_AT, autoAssign: true });
  // タスクYを作った人は、再発行したオペレーターである
  expect(y.createdByUserId).toBe(operator.user!.id);
  // タスクYの履歴に「タスク「部品運搬」から再発行しました（操作: オペレーターの名前）」が残る
  expect(y.histories.map((h) => ({ status: h.status, note: h.note }))).toEqual([
    { status: TaskStatus.PENDING, note: `タスク「${TITLE}」から再発行しました（操作: ${operator.user!.username}）` },
  ]);
  // タスクXは <状態> のままで、タスクXの履歴は増えない
  expect(await testDb().task.findUniqueOrThrow({ where: { id: taskX } })).toEqual(before);
  expect(await testDb().taskHistory.count({ where: { taskId: taskX } })).toBe(0);
});

test('DISPATCH-120 自動割り当ての対象から外したタスクは、外したまま再発行する', async () => {
  await givenTaskX('X120-manual', TaskStatus.FAILED, { autoAssign: false, scheduledAt: null });
  const operator = await world.api.loginAs('OPERATOR');
  const res = await operator.post<{ id: string }>('/tasks/X120-manual/reissue');
  expect(res.status).toBe(201);
  expect(await testDb().task.findUniqueOrThrow({ where: { id: res.body.id } })).toMatchObject({ autoAssign: false, scheduledAt: null });
});

test('DISPATCH-120 再発行したタスクは、見回りを待たずに自動割り当てにかかる', async () => {
  // 割り当て待ちのタスクができたので、見回り（テストの中では1時間）を待たずに自動割り当てが走る
  await givenSetting('dispatch.auto_enabled', 'ON');
  await givenVehicle({ id: 'A120' });
  await givenTaskX('X120-auto', TaskStatus.FAILED, { scheduledAt: null });
  const operator = await world.api.loginAs('OPERATOR');
  const res = await operator.post<{ id: string }>('/tasks/X120-auto/reissue');
  expect(res.status).toBe(201);
  await world.vehicles.waitForCommand('A120', (c) => c.type === 'TASK_ASSIGN' && c.taskId === res.body.id);
});

test.each([
  ['割り当て待ち', TaskStatus.PENDING],
  ['割り当て済み', TaskStatus.ASSIGNED],
  ['実行中', TaskStatus.IN_PROGRESS],
  ['完了', TaskStatus.COMPLETED],
])('DISPATCH-121 %s のタスクは再発行できない', async (_label, status) => {
  const taskX = `X121-${status}`;
  if (status !== TaskStatus.PENDING) await givenVehicle({ id: `A121-${status}` });
  await givenTaskX(taskX, status, status === TaskStatus.PENDING ? {} : { assignedVehicleId: `A121-${status}` });
  const operator = await world.api.loginAs('OPERATOR');

  const res = await operator.post(`/tasks/${taskX}/reissue`);

  // 「失敗・取り消し済みのタスクだけ再発行できます」と断られ、タスクは増えない
  expect(res.status).toBe(409);
  expect(res.body).toEqual({ error: ERROR_NOT_REISSUABLE });
  expect(await testDb().task.count()).toBe(1);
  expect(await testDb().taskHistory.count()).toBe(0);
});

test('DISPATCH-122 存在しないタスクを再発行しようとすると、断る', async () => {
  const operator = await world.api.loginAs('OPERATOR');
  const res = await operator.post('/tasks/X122-nothing/reissue');
  expect(res.status).toBe(404);
  expect(res.body).toEqual({ error: ERROR_NOT_FOUND });
  expect(await testDb().task.count()).toBe(0);
});

test('DISPATCH-124 再発行したことのあるタスクを、もう一度再発行しようとすると、断る', async () => {
  await givenTaskX('X124', TaskStatus.FAILED);
  const operator = await world.api.loginAs('OPERATOR');
  // Given タスクXから再発行したタスクYがある
  const first = await operator.post<{ id: string }>('/tasks/X124/reissue');
  expect(first.status).toBe(201);

  const res = await operator.post('/tasks/X124/reissue');

  // 「このタスクはもう再発行しました」と断られ、タスクは増えない
  expect(res.status).toBe(409);
  expect(res.body).toEqual({ error: ERROR_ALREADY_REISSUED });
  expect(await testDb().task.count()).toBe(2);
});

test('DISPATCH-124 再発行したタスクが失敗したら、そのタスクからはもう一度再発行できる', async () => {
  await givenTaskX('X124-again', TaskStatus.FAILED);
  await givenTaskX('Y124-again', TaskStatus.FAILED, { reissuedFromTaskId: 'X124-again' });
  const operator = await world.api.loginAs('OPERATOR');
  const res = await operator.post<{ id: string }>('/tasks/Y124-again/reissue');
  expect(res.status).toBe(201);
  expect((await testDb().task.findUniqueOrThrow({ where: { id: res.body.id } })).reissuedFromTaskId).toBe('Y124-again');
});

// 2人の再発行を、どちらも「再発行済みか」の確かめを通り抜けたあとで止めて、一意の制約で後のほうが断られる順番を起こす。
// テストがタスクXの行をロックする。再発行は新しいタスクを INSERT し、一意の索引（reissued_from_task_id）に入れたあと、
// 外部キー（新しいタスク → タスクX）の確かめでタスクXの行を読もうとして、テストのロックで待つ。
// 先の人が待っている間に後の人が再発行すると、先の人の行はまだコミットされていないので「再発行済みか」の確かめを通り抜け、
// 一意の索引で先の人のコミットを待つ。ロックを放すと、先の人が通り、後の人は一意の制約の違反で断られる。先に始める人を入れ替えて2回起こす
test.each([
  { first: 'オペ太郎', second: 'オペ花子' },
  { first: 'オペ花子', second: 'オペ太郎' },
])('DISPATCH-125 2人がほぼ同時に同じタスクを再発行しても、新しいタスクは1つだけできる（先に $first）', async ({ first, second }) => {
  const taro = await world.api.loginAs('OPERATOR');
  const hanako = await world.api.loginAs('OPERATOR', 'オペ花子');
  const who = { オペ太郎: taro, オペ花子: hanako } as Record<string, typeof taro>;
  const taskX = 'X125';
  // Given タスクXが失敗である
  await givenTaskX(taskX, TaskStatus.FAILED);

  // When 2人のオペレーターが、ほぼ同時にタスクXを再発行する
  const lock = await lockRow('tasks', taskX);
  const firstRes = who[first].post<{ id?: string; error?: string }>(`/tasks/${taskX}/reissue`);
  await waitForLockWaiters(SQL.insertTask, 1);
  const secondRes = who[second].post<{ id?: string; error?: string }>(`/tasks/${taskX}/reissue`);
  await waitForLockWaiters(SQL.insertTask, 2);
  await lock.commit();
  const [a, b] = await Promise.all([firstRes, secondRes]);

  // Then 新しいタスクは1つだけでき（先の人のもの）、もう一方は「このタスクはもう再発行しました」と断られる
  expect(a.status).toBe(201);
  expect(b.status).toBe(409);
  expect(b.body).toEqual({ error: ERROR_ALREADY_REISSUED });
  const created = await testDb().task.findMany({ where: { reissuedFromTaskId: taskX } });
  expect(created.map((t) => [t.id, t.createdByUserId])).toEqual([[a.body.id, who[first].user!.id]]);
});

test('DISPATCH-123 閲覧者は再発行できない', async () => {
  await givenTaskX('X123', TaskStatus.FAILED);
  const viewer = await world.api.loginAs('VIEWER');

  const res = await viewer.post('/tasks/X123/reissue');

  // 「この操作を行う権限がありません」と断られ、タスクは増えない
  expect(res.status).toBe(403);
  expect(res.body).toEqual({ error: ERROR_FORBIDDEN });
  expect(await testDb().task.count()).toBe(1);
});
