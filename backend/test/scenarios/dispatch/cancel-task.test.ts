// spec/dispatch/cancel-task.feature のシナリオのテスト。外の窓口（HTTP の API・MQTT・画面の Socket.IO・DB）だけを通す（docs/architecture.md の 16.1）
import { expect, test } from 'vitest';
import { LogLevel, TaskStatus, VehicleStatus } from '@prisma/client';
import { eventually, givenSetting, givenTask, givenVehicle, lockRow, setupScenario, testDb, waitForLockWaiters, waitForStatementsDone } from '../../support';
import { SQL, startAutoRunHeldAtVehicle, type AutoRunBody } from './races';

// DISPATCH-034 の「運行管理システムが車両との通信網につながっていない」は、運行管理システムとブローカーの接続だけを切って作る（test/support/brokerLink.ts）
const world = setupScenario({ brokerLink: true });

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

test('DISPATCH-034 運行管理システムが車両との通信網につながっていなくても、取り消しは記録し、つながり直したら中止の命令を送る', async () => {
  // Given タスクXが実行中で、車両Aに割り当てられている
  await givenVehicle({ id: 'A034', name: '車両A', status: VehicleStatus.RUNNING });
  await givenTask({ id: 'X034', title: 'タスクX', status: TaskStatus.IN_PROGRESS, assignedVehicleId: 'A034', startedAt: new Date() });
  const operator = await world.api.loginAs('OPERATOR');
  // And 運行管理システムが車両との通信網につながっていない
  await world.brokerLink.cut();

  // When オペレーターがタスクXを取り消す
  const res = await operator.delete('/tasks/X034');

  // Then タスクXの状態は取り消し済みになる
  expect((await testDb().task.findUniqueOrThrow({ where: { id: 'X034' } })).status).toBe(TaskStatus.CANCELLED);
  // And 応答に警告「車両との通信網につながっていないため、中止の命令がまだ車両に届いていません」が付く
  expect(res.status).toBe(200);
  expect(res.body).toEqual({ message: MESSAGE_ABORTED, warning: '車両との通信網につながっていないため、中止の命令がまだ車両に届いていません' });
  // 切れているあいだは、車両Aに中止の命令は届いていない
  expect(world.vehicles.commandsFor('A034')).toEqual([]);

  // And 運行管理システムが車両との通信網につながり直したら、車両Aに中止の命令（タスクXの ID）が送られる
  await world.brokerLink.restore();
  expect(await world.vehicles.waitForCommand('A034', (c) => c.action === 'CANCEL_TASK')).toEqual({ action: 'CANCEL_TASK', taskId: 'X034' });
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

// ---- 中止の命令の受け取りの確かめ（DISPATCH-039〜044）----
// 「中止の命令から N ミリ秒」は、backend がメモリに覚えた送った時刻で決まるので、テストは本当にその時間を待つ
const CANCEL_ACK_TIMEOUT_MS = 5000;
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
const vehicleLogsOf = async (vehicleId: string) =>
  (await testDb().vehicleLog.findMany({ where: { vehicleId }, orderBy: { id: 'asc' } })).map((l) => ({ level: l.logLevel, message: l.message }));
const historiesOf = async (taskId: string) => (await testDb().taskHistory.findMany({ where: { taskId }, orderBy: { id: 'asc' } })).map((h) => h.note);

/** Given タスクXを取り消し、車両Aに中止の命令を送った（タスクXは取り消し済み） */
async function givenAborted(vehicleId: string, taskId: string) {
  await givenVehicle({ id: vehicleId, status: VehicleStatus.RUNNING });
  await givenTask({ id: taskId, title: 'タスクX', status: TaskStatus.IN_PROGRESS, assignedVehicleId: vehicleId, startedAt: new Date() });
  const operator = await world.api.loginAs('OPERATOR');
  expect((await operator.delete(`/tasks/${taskId}`)).status).toBe(200);
  await world.vehicles.waitForCommand(vehicleId, (c) => c.action === 'CANCEL_TASK' && c.taskId === taskId);
  expect((await testDb().task.findUniqueOrThrow({ where: { id: taskId } })).status).toBe(TaskStatus.CANCELLED);
  return operator;
}

const progressOf = (vehicleId: string, taskId: string, status: TaskStatus) =>
  world.vehicles.taskProgress(vehicleId, { taskId, status, phase: 'TO_TARGET', progress: 50, message: '' });

test('DISPATCH-039 中止の命令のあと、車両から中止の知らせが届いたら、受け取れたとして記録する', async () => {
  await givenAborted('A039', 'X039');
  await pause(3000);

  await progressOf('A039', 'X039', TaskStatus.CANCELLED);

  await eventually(async () => expect(await vehicleLogsOf('A039')).toContainEqual({ level: LogLevel.INFO, message: '車両 A039 がタスク [タスクX] の中止を受け取りました' }));
  expect((await testDb().task.findUniqueOrThrow({ where: { id: 'X039' } })).status).toBe(TaskStatus.CANCELLED);
  // 受け取れたので、5000 ミリ秒を過ぎても「届いていません」は残らない
  await pause(CANCEL_ACK_TIMEOUT_MS - 3000 + 1000);
  expect((await vehicleLogsOf('A039')).map((l) => l.message)).not.toContain('タスク [タスクX] の中止が、車両 A039 に届いていません');
});

test('DISPATCH-040 中止の命令から 5000 ミリ秒、車両の受け取りが確かめられなければ、車両の記録に警告を残す（画面に出し続けるのはまだ）', { timeout: 20000 }, async () => {
  const operator = await givenAborted('A040', 'X040');
  const screen = await world.openScreen(operator);
  const message = 'タスク [タスクX] の中止が、車両 A040 に届いていません';

  expect(await screen.waitForEvent<Record<string, unknown>>('log:new', (p) => p.vehicleId === 'A040' && p.message === message, CANCEL_ACK_TIMEOUT_MS + 2000)).toMatchObject({ level: 'WARN' });
  expect(await vehicleLogsOf('A040')).toContainEqual({ level: LogLevel.WARN, message });
});

test.each([
  { label: '中止の命令から 6000 ミリ秒たっている', key: 'late', acked: false },
  { label: '車両Aから、タスクXを中止したという知らせがもう届いている', key: 'acked', acked: true },
])('DISPATCH-041 $label とき、その車両がタスクを進めていたら、異常として緊急停止の命令を送る', { timeout: 20000 }, async ({ key, acked }) => {
  const vehicleId = `A041${key}`;
  const taskId = `X041${key}`;
  const operator = await givenAborted(vehicleId, taskId);
  const screen = await world.openScreen(operator);
  if (acked) {
    await progressOf(vehicleId, taskId, TaskStatus.CANCELLED);
    await eventually(async () => expect((await vehicleLogsOf(vehicleId)).map((l) => l.message)).toContain(`車両 ${vehicleId} がタスク [タスクX] の中止を受け取りました`));
  } else {
    await pause(6000);
  }

  await progressOf(vehicleId, taskId, TaskStatus.IN_PROGRESS);

  const message = `車両 ${vehicleId} が、取り消したタスク [タスクX] を進めています`;
  expect(await screen.waitForEvent<Record<string, unknown>>('log:new', (p) => p.vehicleId === vehicleId && p.message === message)).toMatchObject({ level: 'ERROR' });
  await eventually(async () => expect(await vehicleLogsOf(vehicleId)).toContainEqual({ level: LogLevel.ERROR, message }));
  await world.vehicles.waitForCommand(vehicleId, (c) => c.action === 'EMERGENCY_STOP');
  expect((await testDb().task.findUniqueOrThrow({ where: { id: taskId } })).status).toBe(TaskStatus.CANCELLED);
});

test.each([TaskStatus.IN_PROGRESS, TaskStatus.FAILED])(
  'DISPATCH-042 取り消してから 5000 ミリ秒のうちに届いた %s の進捗は、行き違いとして無視する',
  async (status) => {
    const vehicleId = `A042-${status}`;
    const taskId = `X042-${status}`;
    await givenAborted(vehicleId, taskId);
    await pause(3000);
    const historiesBefore = await historiesOf(taskId);
    const logsBefore = await vehicleLogsOf(vehicleId);

    await progressOf(vehicleId, taskId, status);
    await pause(1000); // 無視するので、処理し終わったことを示すものが無い。少し待つ

    expect((await testDb().task.findUniqueOrThrow({ where: { id: taskId } })).status).toBe(TaskStatus.CANCELLED);
    expect(await historiesOf(taskId)).toEqual(historiesBefore);
    expect(await vehicleLogsOf(vehicleId)).toEqual(logsBefore);
    expect(world.vehicles.commandsFor(vehicleId).filter((c) => c.action === 'EMERGENCY_STOP')).toEqual([]);
  },
  10000,
);

test.each([3000, 6000])('DISPATCH-043 取り消したあとに完了の知らせが届いたら、%i ミリ秒後でも、タスクを完了にする', { timeout: 15000 }, async (afterMs) => {
  const vehicleId = `A043-${afterMs}`;
  const taskId = `X043-${afterMs}`;
  await givenAborted(vehicleId, taskId);
  await pause(afterMs);

  const before = new Date();
  await progressOf(vehicleId, taskId, TaskStatus.COMPLETED);

  await eventually(async () => expect((await testDb().task.findUniqueOrThrow({ where: { id: taskId } })).status).toBe(TaskStatus.COMPLETED));
  const task = await testDb().task.findUniqueOrThrow({ where: { id: taskId } });
  expect(task.completedAt!.getTime()).toBeGreaterThanOrEqual(before.getTime());
  expect(await historiesOf(taskId)).toContain(`取り消したあとに、車両 ${vehicleId} から完了の知らせが届きました`);
  await eventually(async () => expect((await vehicleLogsOf(vehicleId)).map((l) => l.message)).toContain('タスク「タスクX」: 完了しました'));
});

test('DISPATCH-044 取り消したあとに届いた失敗の知らせは、いつでも無視する', { timeout: 15000 }, async () => {
  await givenAborted('A044', 'X044');
  await pause(6000);
  const historiesBefore = await historiesOf('X044');
  const logsBefore = await vehicleLogsOf('A044');

  await progressOf('A044', 'X044', TaskStatus.FAILED);
  await pause(1000);

  expect((await testDb().task.findUniqueOrThrow({ where: { id: 'X044' } })).status).toBe(TaskStatus.CANCELLED);
  expect(await historiesOf('X044')).toEqual(historiesBefore);
  expect(await vehicleLogsOf('A044')).toEqual(logsBefore);
});
