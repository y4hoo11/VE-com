// spec/dispatch/cancel-task.feature のシナリオのテスト。外の窓口（HTTP の API・MQTT・画面の Socket.IO・DB）だけを通す（docs/architecture.md の 16.1）
//
// 書いていないもの：
//   - DISPATCH-034（@未確認。車両との通信網につながっていないときの警告）… テストの中でブローカーとの接続だけを切る手段がまだ無い
import { expect, test } from 'vitest';
import { LogLevel, TaskStatus, VehicleStatus } from '@prisma/client';
import { eventually, givenSetting, givenTask, givenVehicle, lockRow, setupScenario, testDb, waitForLockWaiters, waitForStatementsDone } from '../../support';
import { SQL, startAutoRunHeldAtVehicle, type AutoRunBody } from './races';

const world = setupScenario();

const MESSAGE_CANCELLED = 'タスクをキャンセル（削除）しました';
const MESSAGE_ABORTED = 'タスクを中止しました';
const ERROR_FINISHED = '既に完了・失敗・キャンセル済みのタスクです';
const ERROR_FORBIDDEN = 'この操作を行う権限がありません';

test('DISPATCH-030 割り当て待ちのタスクを取り消すと、車両には何も送らずに取り消す', async () => {
  // 車両がいても何も送らないことを見るため、待機中の車両を置いておく
  await givenVehicle({ id: 'A030' });
  await givenTask({ id: 'X030', title: 'タスクX' });
  const operator = await world.api.loginAs('OPERATOR');

  const before = new Date();
  const res = await operator.delete('/tasks/X030');
  const after = new Date();

  // 応答は「タスクをキャンセル（削除）しました」
  expect(res.status).toBe(200);
  expect(res.body).toEqual({ message: MESSAGE_CANCELLED });
  // タスクXの状態は取り消し済みになり、終了日時に今の時刻が入る
  const task = await testDb().task.findUniqueOrThrow({ where: { id: 'X030' }, include: { histories: true } });
  expect(task.status).toBe(TaskStatus.CANCELLED);
  expect(task.completedAt!.getTime()).toBeGreaterThanOrEqual(before.getTime());
  expect(task.completedAt!.getTime()).toBeLessThanOrEqual(after.getTime());
  // タスクの履歴に「タスク「タスクX」がキャンセルされました（操作: オペレーターの名前）」が残る
  expect(task.histories.map((h) => ({ status: h.status, note: h.note }))).toEqual([
    { status: TaskStatus.CANCELLED, note: `タスク「タスクX」がキャンセルされました（操作: ${operator.user!.username}）` },
  ]);
  // 車両には何も送られない
  const flush = await world.flushCommands(operator);
  expect(world.vehicles.commands.filter((c) => c.vehicleId !== flush)).toEqual([]);
});

test.each([
  ['割り当て済み', TaskStatus.ASSIGNED],
  ['実行中', TaskStatus.IN_PROGRESS],
])('DISPATCH-031 %s のタスクを取り消すと、車両に中止の命令を送り、車両を待機中に戻す', async (_label, status) => {
  const vehicleId = `A031-${status}`;
  const taskX = `X031-${status}`;
  const taskY = `Y031-${status}`;
  // Given タスクXが <状態> で、車両A（作業中）に割り当てられている。車両Aはほかのタスクを持っていない
  await givenVehicle({ id: vehicleId, name: '車両A', status: VehicleStatus.RUNNING });
  await givenTask({ id: taskX, title: 'タスクX', status, assignedVehicleId: vehicleId, ...(status === TaskStatus.IN_PROGRESS ? { startedAt: new Date() } : {}) });
  // 「見回りを待たずに自動割り当てが走る」を確かめるため、自動割り当てを ON にし、割り当て待ちのタスクYを置いておく。
  // 定期の見回りはテストの中では走らない（setupEnv.ts で1時間にしている）ので、Y が割り当てられたら取り消しが頼んだ割り当て
  await givenSetting('dispatch.auto_enabled', 'ON');
  await givenTask({ id: taskY, title: 'タスクY', startLocation: 'Dock-A', targetLocation: 'Home' });
  const operator = await world.api.loginAs('OPERATOR');

  // When オペレーターがタスクXを取り消す
  const before = new Date();
  const res = await operator.delete(`/tasks/${taskX}`);
  const after = new Date();

  // 応答は「タスクを中止しました」
  expect(res.status).toBe(200);
  expect(res.body).toEqual({ message: MESSAGE_ABORTED });

  // 車両Aに中止の命令（タスクXの ID）が、ブローカー経由で届く
  const command = await world.vehicles.waitForCommand(vehicleId, (c) => c.action === 'CANCEL_TASK');
  expect(command).toEqual({ action: 'CANCEL_TASK', taskId: taskX });

  // タスクXの状態は取り消し済みになり、終了日時に今の時刻が入る
  const task = await testDb().task.findUniqueOrThrow({ where: { id: taskX } });
  expect(task.status).toBe(TaskStatus.CANCELLED);
  expect(task.completedAt!.getTime()).toBeGreaterThanOrEqual(before.getTime());
  expect(task.completedAt!.getTime()).toBeLessThanOrEqual(after.getTime());

  // 車両Aの状態は待機中になり、見回りを待たずに自動割り当てが走る：
  // 空いた車両Aに、割り当て待ちのタスクYの割り当ての命令が届く（自動割り当ては待機中の車両しか選ばないので、
  // これで車両Aが待機中に戻ったことも分かる。DB の状態は、Y の割り当てで作業中に変わるので直接は見ない）
  const assign = await world.vehicles.waitForCommand(vehicleId, (c) => c.type === 'TASK_ASSIGN' && c.taskId === taskY);
  expect(assign).toMatchObject({ type: 'TASK_ASSIGN', taskId: taskY });

  // 車両Aの記録に、警告として「タスク [タスクX] を中止しました（CANCEL_TASK, 操作: オペレーターの名前）」が残る
  const logs = await testDb().vehicleLog.findMany({ where: { vehicleId } });
  expect(logs.map((l) => ({ level: l.logLevel, message: l.message }))).toContainEqual({
    level: LogLevel.WARN,
    message: `タスク [タスクX] を中止しました（CANCEL_TASK, 操作: ${operator.user!.username}）`,
  });
});

test.each([
  ['異常停止中', VehicleStatus.ERROR],
  ['通信断', VehicleStatus.OFFLINE],
])('DISPATCH-033 車両が %s なら、タスクを中止しても車両の状態は変えない', async (_label, vehicleStatus) => {
  const vehicleId = `A033-${vehicleStatus}`;
  const taskX = `X033-${vehicleStatus}`;
  await givenVehicle({ id: vehicleId, status: vehicleStatus });
  await givenTask({ id: taskX, title: 'タスクX', status: TaskStatus.ASSIGNED, assignedVehicleId: vehicleId });
  const operator = await world.api.loginAs('OPERATOR');

  const res = await operator.delete(`/tasks/${taskX}`);

  expect(res.status).toBe(200);
  expect((await testDb().task.findUniqueOrThrow({ where: { id: taskX } })).status).toBe(TaskStatus.CANCELLED);
  // 車両Aに中止の命令が送られる
  expect(await world.vehicles.waitForCommand(vehicleId, (c) => c.action === 'CANCEL_TASK')).toEqual({ action: 'CANCEL_TASK', taskId: taskX });
  // 車両Aの状態は <車両の状態> のままである
  expect((await testDb().vehicle.findUniqueOrThrow({ where: { id: vehicleId } })).status).toBe(vehicleStatus);
});

test.each([
  ['完了', TaskStatus.COMPLETED],
  ['失敗', TaskStatus.FAILED],
  ['取り消し済み', TaskStatus.CANCELLED],
])('DISPATCH-032 %s のタスクは取り消せない', async (_label, status) => {
  const vehicleId = `A032-${status}`;
  const taskX = `X032-${status}`;
  await givenVehicle({ id: vehicleId });
  await givenTask({ id: taskX, title: 'タスクX', status, assignedVehicleId: vehicleId, completedAt: new Date('2026-12-01T10:00:00+09:00') });
  const before = await testDb().task.findUniqueOrThrow({ where: { id: taskX } });
  const operator = await world.api.loginAs('OPERATOR');

  const res = await operator.delete(`/tasks/${taskX}`);

  // 「既に完了・失敗・キャンセル済みのタスクです」と断られ、何も変わらない
  expect(res.status).toBe(409);
  expect(res.body).toEqual({ error: ERROR_FINISHED });
  expect(await testDb().task.findUniqueOrThrow({ where: { id: taskX } })).toEqual(before);
  expect(await testDb().taskHistory.count({ where: { taskId: taskX } })).toBe(0);
  expect((await testDb().vehicle.findUniqueOrThrow({ where: { id: vehicleId } })).status).toBe(VehicleStatus.IDLE);
  await world.flushCommands(operator);
  expect(world.vehicles.commandsFor(vehicleId)).toEqual([]);
});

test('DISPATCH-035 存在しないタスクを取り消そうとすると、断る', async () => {
  const operator = await world.api.loginAs('OPERATOR');
  const res = await operator.delete('/tasks/X035-nothing');
  expect(res.status).toBe(404);
  expect(res.body).toEqual({ error: 'タスクが見つかりません' });
});

test('DISPATCH-036 閲覧者は取り消せない', async () => {
  await givenTask({ id: 'X036', title: 'タスクX' });
  const viewer = await world.api.loginAs('VIEWER');

  const res = await viewer.delete('/tasks/X036');

  // 「この操作を行う権限がありません」と断られ、タスクXは変わらない
  expect(res.status).toBe(403);
  expect(res.body).toEqual({ error: ERROR_FORBIDDEN });
  expect((await testDb().task.findUniqueOrThrow({ where: { id: 'X036' } })).status).toBe(TaskStatus.PENDING);
  expect(await testDb().taskHistory.count({ where: { taskId: 'X036' } })).toBe(0);
});

const PROGRESS = {
  実行中: TaskStatus.IN_PROGRESS,
  完了: TaskStatus.COMPLETED,
  失敗: TaskStatus.FAILED,
  取り消し済み: TaskStatus.CANCELLED,
} as const;
const FINISHED_STATES = { 完了: TaskStatus.COMPLETED, 失敗: TaskStatus.FAILED } as const;

test.each(
  (Object.keys(FINISHED_STATES) as (keyof typeof FINISHED_STATES)[]).flatMap((state) =>
    (Object.keys(PROGRESS) as (keyof typeof PROGRESS)[]).map((progress) => [state, progress] as const),
  ),
)('DISPATCH-075 %s のタスクに車両から %s の進捗が届いても、無視する', async (state, progress) => {
  const key = `${FINISHED_STATES[state]}-${PROGRESS[progress]}`;
  const vehicleId = `A075-${key}`;
  const taskX = `X075-${key}`;
  const taskZ = `Z075-${key}`;
  await givenVehicle({ id: vehicleId });
  await givenTask({ id: taskX, title: 'タスクX', status: FINISHED_STATES[state], assignedVehicleId: vehicleId, completedAt: new Date('2026-12-01T10:00:00+09:00') });
  const before = await testDb().task.findUniqueOrThrow({ where: { id: taskX } });

  // When 車両Aから、タスクXが <進捗> になったという知らせが届く
  await world.vehicles.taskProgress(vehicleId, { taskId: taskX, status: PROGRESS[progress], phase: 'TO_TARGET', progress: 50 });

  // 知らせを処理し終わったことを確かめるための印：同じ車両から、割り当て済みのタスクZの進捗を続けて送り、Z が書き込まれるまで待つ。
  // backend は同じ車両の知らせを届いた順に処理し始め、X の分は DB を1回読むだけで終わる（Z の分は読んだあとに書き込む）ので、
  // Z が書き込まれたら X の分も終わっている
  await givenTask({ id: taskZ, title: 'タスクZ', status: TaskStatus.ASSIGNED, assignedVehicleId: vehicleId });
  await world.vehicles.taskProgress(vehicleId, { taskId: taskZ, status: TaskStatus.IN_PROGRESS, phase: 'TO_START' });
  await eventually(async () => expect((await testDb().task.findUniqueOrThrow({ where: { id: taskZ } })).status).toBe(TaskStatus.IN_PROGRESS));

  // タスクXは <状態> のままで、タスクの履歴も車両の記録も増えない
  expect(await testDb().task.findUniqueOrThrow({ where: { id: taskX } })).toEqual(before);
  expect(await testDb().taskHistory.count({ where: { taskId: taskX } })).toBe(0);
  // Z の記録は、Z を書き込んだあとに残るので、残るまで待つ
  await eventually(async () => {
    const logs = await testDb().vehicleLog.findMany({ where: { vehicleId } });
    // 割り当て済みの Z の最初の知らせなので、受け取ったことも残る（DISPATCH-025）
    expect(logs.map((l) => l.message)).toEqual([`車両 ${vehicleId} がタスク [タスクZ] を受け取りました`, 'タスク「タスクZ」: 出発地へ移動中']);
  });
});

// 車両からの失敗の知らせを「読み込んだあと・書き込む前」で止めて、その間に取り消しを通す。
// テストがタスクXの行をロックし、先に取り消し（タスクの行の SELECT … FOR UPDATE で待つ）、次に失敗の知らせを送る。
// 知らせの処理は、タスクを読む所はロックしないので通り（読んで終わっていなかったので画面へ進捗を知らせる）、書き込み（UPDATE）で待つ。
// PostgreSQL は同じ行を待つものを待ち始めた順に通すので、ロックを放すと取り消しが先に書き込み、
// 知らせの書き込みは「終わっていないときだけ」の条件に合わなくなって何も書かない
test('DISPATCH-045 取り消しとほぼ同時に車両から失敗の知らせが届いても、取り消しを上書きしない', async () => {
  const operator = await world.api.loginAs('OPERATOR');
  const screen = await world.openScreen(operator);
  const vehicleId = 'A045';
  const taskId = 'X045';
  // Given タスクXが実行中で、車両Aに割り当てられている
  await givenVehicle({ id: vehicleId, status: VehicleStatus.RUNNING });
  await givenTask({ id: taskId, title: 'タスクX', status: TaskStatus.IN_PROGRESS, assignedVehicleId: vehicleId, startedAt: new Date() });

  const lock = await lockRow('tasks', taskId);
  const cancelling = operator.delete(`/tasks/${taskId}`);
  await waitForLockWaiters(SQL.lockTask);
  // And 車両Aから、タスクXに失敗したという知らせが届き、運行管理システムがタスクXを読み込んだ
  await world.vehicles.taskProgress(vehicleId, { taskId, status: TaskStatus.FAILED, message: '経路が見つかりません' });
  await screen.waitForEvent<{ taskId: string; status: string }>('task:progress', (p) => p.taskId === taskId && p.status === TaskStatus.FAILED);
  await waitForLockWaiters(SQL.updateTask);
  // When その知らせを書き込む前に、オペレーターがタスクXを取り消す（先に待っていた取り消しが先に書き込む）
  await lock.commit();
  const cancel = await cancelling;
  expect(cancel.status).toBe(200);
  expect(cancel.body).toEqual({ message: MESSAGE_ABORTED });
  // 知らせの書き込み（UPDATE）が終わるまで待つ（何も書かずに終わる）
  await waitForStatementsDone(SQL.updateTask);

  // Then タスクXは取り消し済みのままで、失敗にはならない。タスクの履歴に失敗は残らない
  const task = await testDb().task.findUniqueOrThrow({ where: { id: taskId }, include: { histories: true } });
  expect(task.status).toBe(TaskStatus.CANCELLED);
  expect(task.histories.map((h) => h.status)).toEqual([TaskStatus.CANCELLED]);
  const logs = await testDb().vehicleLog.findMany({ where: { vehicleId } });
  expect(logs.map((l) => l.message)).not.toContainEqual(expect.stringContaining('失敗しました'));
});

// 自動割り当てを「車両を選んだあと・書き込む前」で止めて、その間に取り消す。
// テストが車両の行をロックして backend を止め（割り当ては車両のロックで待つ）、取り消し（タスクの行をロックする。車両の行には触れない）を通してから放す
test('DISPATCH-037 自動割り当てが書き込む前に取り消したら、車両には何も送らない', async () => {
  await givenSetting('dispatch.auto_enabled', 'ON');
  const operator = await world.api.loginAs('OPERATOR');
  const vehicleId = 'A037';
  const taskId = 'X037';
  await givenVehicle({ id: vehicleId });
  // Given タスクXが割り当て待ちである
  await givenTask({ id: taskId, title: 'タスクX', startLocation: 'Dock-A', targetLocation: 'Dock-B' });
  // And 自動割り当ての見回りで、タスクXの割り当て先に車両Aが選ばれている
  const { lock, pending } = await startAutoRunHeldAtVehicle(operator, vehicleId);

  // When 自動割り当てが書き込む前に、オペレーターがタスクXを取り消す
  const cancel = await operator.delete(`/tasks/${taskId}`);
  await lock.commit();
  const run = await pending;

  // Then タスクXは取り消し済みになり、自動割り当ての書き込みは通らない
  expect(cancel.status).toBe(200);
  expect(cancel.body).toEqual({ message: MESSAGE_CANCELLED });
  expect(run.body.assigned).toBe(0);
  const task = await testDb().task.findUniqueOrThrow({ where: { id: taskId }, include: { histories: true } });
  expect(task).toMatchObject({ status: TaskStatus.CANCELLED, assignedVehicleId: null });
  expect(task.histories.map((h) => h.status)).toEqual([TaskStatus.CANCELLED]);
  expect((await testDb().vehicle.findUniqueOrThrow({ where: { id: vehicleId } })).status).toBe(VehicleStatus.IDLE);
  // And 車両Aには何も送られない
  await world.flushCommands(operator);
  expect(world.vehicles.commandsFor(vehicleId)).toEqual([]);
});

// 自動割り当ての書き込みが終わった（「今すぐ割り当て」の応答が返った）直後に取り消す。順番は応答を待つことで決まるので、ロックは要らない
test('DISPATCH-038 自動割り当てが書き込んだ直後に取り消したら、割り当ての命令のあとに中止の命令を送る', async () => {
  await givenSetting('dispatch.auto_enabled', 'ON');
  const operator = await world.api.loginAs('OPERATOR');
  const vehicleId = 'A038';
  const taskId = 'X038';
  await givenVehicle({ id: vehicleId });
  // Given タスクXが割り当て待ちである。自動割り当ての見回りで、タスクXの割り当て先に車両Aが選ばれ、書き込んだ
  await givenTask({ id: taskId, title: 'タスクX', startLocation: 'Dock-A', targetLocation: 'Dock-B' });
  const run = await operator.post<AutoRunBody>('/dispatch/auto/run');
  expect(run.body.assigned).toBe(1);

  // When 自動割り当てが書き込んだ直後に、オペレーターがタスクXを取り消す
  const cancel = await operator.delete(`/tasks/${taskId}`);

  // Then タスクXは割り当て済みを経て取り消し済みになる
  expect(cancel.status).toBe(200);
  expect(cancel.body).toEqual({ message: MESSAGE_ABORTED });
  const task = await testDb().task.findUniqueOrThrow({ where: { id: taskId }, include: { histories: { orderBy: { id: 'asc' } } } });
  expect(task.status).toBe(TaskStatus.CANCELLED);
  expect(task.histories.map((h) => h.status)).toEqual([TaskStatus.ASSIGNED, TaskStatus.CANCELLED]);
  expect((await testDb().vehicle.findUniqueOrThrow({ where: { id: vehicleId } })).status).toBe(VehicleStatus.IDLE);
  // And 車両Aに割り当ての命令と中止の命令が順に送られる
  await world.flushCommands(operator);
  expect(world.vehicles.commandsFor(vehicleId).map((c) => c.type ?? c.action)).toEqual(['TASK_ASSIGN', 'CANCEL_TASK']);
});
