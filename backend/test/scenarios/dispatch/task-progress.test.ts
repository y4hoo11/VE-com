// spec/dispatch/task-lifecycle.feature の「タスクの状態を、担当車両から届いた進捗（agv/{id}/task）に合わせる」のうち、
// 実行中の知らせと、届かなかったことにする知らせのシナリオのテスト（完了・失敗・中止の知らせは task-finish-report.test.ts）。
// 外の窓口（HTTP の API・MQTT・画面の Socket.IO・DB）だけを通す（docs/architecture.md の 16.1）
import { expect, test } from 'vitest';
import { LogLevel, TaskStatus, VehicleStatus } from '@prisma/client';
import { eventually, givenTask, givenVehicle, setupScenario, testDb } from '../../support';

const world = setupScenario();

const historiesOf = async (taskId: string) =>
  (await testDb().taskHistory.findMany({ where: { taskId }, orderBy: { id: 'asc' } })).map((h) => ({ status: h.status, note: h.note }));
const logsOf = async (vehicleId: string) =>
  (await testDb().vehicleLog.findMany({ where: { vehicleId }, orderBy: { id: 'asc' } })).map((l) => ({ level: l.logLevel, message: l.message }));

/**
 * その車両からここまでに届いた進捗を、backend が処理し終わるまで待つ。
 * 進捗は車両ごとに1列で届いた順に処理される（shared/mqttInbox.ts）ので、状態の入っていない進捗を後ろに送り、
 * それを無視した記録（TASK_PROGRESS_UNKNOWN。DISPATCH-078）が残るのを待つ。タスクも記録も変わらない
 */
async function waitProgressProcessed(vehicleId: string) {
  const taskId = `flush-${vehicleId}-${Math.random().toString(16).slice(2, 8)}`;
  await world.vehicles.publish(vehicleId, 'task', { taskId, phase: 'TO_START', progress: 0, message: '' });
  await eventually(() => expect(world.devLog.records()).toContainEqual(expect.objectContaining({ event: 'TASK_PROGRESS_UNKNOWN', vehicleId, taskId })));
}

/** Given タスクXが実行中（段階: 出発地へ移動中）で、車両Aに割り当てられている（車両Aから届いた知らせで、実行中にする） */
async function givenInProgressToStart(vehicleId: string, taskId: string) {
  await givenVehicle({ id: vehicleId, status: VehicleStatus.RUNNING });
  await givenTask({ id: taskId, title: 'タスクX', status: TaskStatus.ASSIGNED, assignedVehicleId: vehicleId });
  await world.vehicles.taskProgress(vehicleId, { taskId, status: TaskStatus.IN_PROGRESS, phase: 'TO_START', progress: 10, message: '' });
  await eventually(async () => expect(await historiesOf(taskId)).toEqual([{ status: TaskStatus.IN_PROGRESS, note: '出発地へ移動中' }]));
  return testDb().task.findUniqueOrThrow({ where: { id: taskId } });
}

test('DISPATCH-070 車両から実行中の知らせが届いたら、タスクを実行中にする', async () => {
  // Given タスクXが割り当て済みで、車両Aに割り当てられている
  await givenVehicle({ id: 'A070' });
  await givenTask({ id: 'X070', title: 'タスクX', status: TaskStatus.ASSIGNED, assignedVehicleId: 'A070' });
  expect((await testDb().task.findUniqueOrThrow({ where: { id: 'X070' } })).startedAt).toBeNull();

  // When 車両Aから、タスクXが実行中（段階: 出発地へ移動中）になったという知らせが届く
  const before = new Date();
  await world.vehicles.taskProgress('A070', { taskId: 'X070', status: TaskStatus.IN_PROGRESS, phase: 'TO_START', progress: 0, message: '' });

  // Then タスクXの状態は実行中になり、開始日時に今の時刻が入る（まだ入っていなければ）
  const task = await eventually(async () => {
    const t = await testDb().task.findUniqueOrThrow({ where: { id: 'X070' } });
    expect(t.status).toBe(TaskStatus.IN_PROGRESS);
    return t;
  });
  const after = new Date();
  expect(task.startedAt!.getTime()).toBeGreaterThanOrEqual(before.getTime());
  expect(task.startedAt!.getTime()).toBeLessThanOrEqual(after.getTime());
  // And タスクの履歴に「出発地へ移動中」が残る
  expect(await historiesOf('X070')).toEqual([{ status: TaskStatus.IN_PROGRESS, note: '出発地へ移動中' }]);
  // And 車両Aの記録に「タスク「タスクX」: 出発地へ移動中」が残る
  await eventually(async () => expect(await logsOf('A070')).toContainEqual({ level: LogLevel.INFO, message: 'タスク「タスクX」: 出発地へ移動中' }));
});

test('DISPATCH-074 同じ段階の進捗が続けて届いたら、進捗の値だけを変え、履歴は増やさない', async () => {
  const operator = await world.api.loginAs('OPERATOR');
  const screen = await world.openScreen(operator);
  // Given タスクXが実行中（段階: 出発地へ移動中）で、車両Aに割り当てられている
  const given = await givenInProgressToStart('A074', 'X074');
  await eventually(async () => expect(await logsOf('A074')).toContainEqual({ level: LogLevel.INFO, message: 'タスク「タスクX」: 出発地へ移動中' }));
  const historiesBefore = await historiesOf('X074');
  const logsBefore = await logsOf('A074');

  // When 車両Aから、タスクXが実行中（段階: 出発地へ移動中、進み具合 40%）だという知らせが届く
  await world.vehicles.taskProgress('A074', { taskId: 'X074', status: TaskStatus.IN_PROGRESS, phase: 'TO_START', progress: 40, message: '' });

  // Then 画面の進捗だけが 40% に変わり
  expect(await screen.waitForEvent<Record<string, unknown>>('task:progress', (p) => p.taskId === 'X074' && p.progress === 40)).toMatchObject({
    vehicleId: 'A074',
    status: TaskStatus.IN_PROGRESS,
    phase: 'TO_START',
  });
  // タスクの履歴と車両の記録は増えない
  await waitProgressProcessed('A074');
  expect(await historiesOf('X074')).toEqual(historiesBefore);
  expect(await logsOf('A074')).toEqual(logsBefore);
  expect(await testDb().task.findUniqueOrThrow({ where: { id: 'X074' } })).toEqual(given);
});

test('DISPATCH-079 段階の変わった進捗が届いたら、履歴に残す', async () => {
  // Given タスクXが実行中（段階: 出発地へ移動中）で、車両Aに割り当てられている
  const given = await givenInProgressToStart('A079', 'X079');

  // When 車両Aから、タスクXが実行中（段階: 荷積み中）になったという知らせが届く
  await world.vehicles.taskProgress('A079', { taskId: 'X079', status: TaskStatus.IN_PROGRESS, phase: 'LOADING', progress: 50, message: '' });

  // Then タスクの履歴に「荷積み中」が残る
  await eventually(async () =>
    expect(await historiesOf('X079')).toEqual([
      { status: TaskStatus.IN_PROGRESS, note: '出発地へ移動中' },
      { status: TaskStatus.IN_PROGRESS, note: '荷積み中' },
    ]),
  );
  // And タスクXの状態は実行中のままである（開始日時も変わらない）
  expect(await testDb().task.findUniqueOrThrow({ where: { id: 'X079' } })).toMatchObject({ status: TaskStatus.IN_PROGRESS, startedAt: given.startedAt, completedAt: null });
});

test('DISPATCH-077 存在しないタスクの進捗は無視する', async () => {
  await givenVehicle({ id: 'A077', status: VehicleStatus.RUNNING });
  const operator = await world.api.loginAs('OPERATOR');
  const screen = await world.openScreen(operator);

  // When 車両Aから、存在しないタスク ID の進捗が届く
  await world.vehicles.taskProgress('A077', { taskId: 'NO-SUCH-077', status: TaskStatus.COMPLETED, phase: null, progress: 100, message: '' });

  // Then 無視する：タスクは作られず、履歴も車両の記録も残らず、画面にも知らせない。車両にも何も送らない
  await waitProgressProcessed('A077');
  expect(await testDb().task.findUnique({ where: { id: 'NO-SUCH-077' } })).toBeNull();
  expect(await testDb().taskHistory.count({ where: { taskId: 'NO-SUCH-077' } })).toBe(0);
  expect(await logsOf('A077')).toEqual([]);
  expect(screen.eventsNamed<Record<string, unknown>>('task:progress').filter((p) => p.taskId === 'NO-SUCH-077')).toEqual([]);
  expect((await testDb().vehicle.findUniqueOrThrow({ where: { id: 'A077' } })).status).toBe(VehicleStatus.RUNNING);
  await world.flushCommands(operator);
  expect(world.vehicles.commandsFor('A077')).toEqual([]);
});
