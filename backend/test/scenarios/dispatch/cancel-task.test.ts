// spec/dispatch/cancel-task.feature のシナリオのテスト。外の窓口（HTTP の API・MQTT・画面の Socket.IO・DB）だけを通す（docs/architecture.md の 16.1）
//
// 書いていないもの：
//   - DISPATCH-034（@未確認。車両との通信網につながっていないときの警告）… テストの中でブローカーとの接続だけを切る手段がまだ無い
import { expect, test } from 'vitest';
import { LogLevel, TaskStatus, VehicleStatus } from '@prisma/client';
import { eventually, givenSetting, givenTask, givenVehicle, setupScenario, testDb } from '../../support';
import { offsets, raceAutoDispatchAndCancel, startAfter, type CancelRaceOrder } from './races';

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
  const logs = await testDb().vehicleLog.findMany({ where: { vehicleId } });
  expect(logs.map((l) => l.message)).toEqual(['タスク「タスクZ」: 出発地へ移動中']);
});

// 車両からの失敗の知らせと、オペレーターの取り消しを同時に起こす。始めるずれを変えながらくり返す。
// どの順番になったかは、画面への進捗の知らせ（task:progress）で見分ける：backend は、タスクを読んで終わっていなかったときだけ、
// 書き込む前に画面へ進捗を知らせる。取り消しが通ったのに進捗の知らせが届いていれば、「知らせを読み込んだあと、書き込む前に取り消した」順番
test('DISPATCH-045 取り消しとほぼ同時に車両から失敗の知らせが届いても、取り消しを上書きしない', async () => {
  const operator = await world.api.loginAs('OPERATOR');
  const screen = await world.openScreen(operator);
  const MAX_TRIES = 80;
  const rounds: { taskId: string; vehicleId: string; cancelStatus: number }[] = [];
  const orders = new Set<string>();
  const progressSeen = (taskId: string) => screen.eventsNamed<{ taskId: string }>('task:progress').some((p) => p.taskId === taskId);

  for (let i = 0; i < MAX_TRIES && !(orders.has('read-then-cancel') && orders.has('failure-first')); i++) {
    const vehicleId = `A045-${i}`;
    const taskId = `X045-${i}`;
    // Given タスクXが実行中で、車両Aに割り当てられている
    await givenVehicle({ id: vehicleId, status: VehicleStatus.RUNNING });
    await givenTask({ id: taskId, title: `タスク${taskId}`, status: TaskStatus.IN_PROGRESS, assignedVehicleId: vehicleId, startedAt: new Date() });

    const [failAfter, cancelAfter] = offsets(i);
    const [, cancel] = await Promise.all([
      startAfter(failAfter, () => world.vehicles.taskProgress(vehicleId, { taskId, status: TaskStatus.FAILED, message: '経路が見つかりません' })),
      startAfter(cancelAfter, () => operator.delete(`/tasks/${taskId}`)),
    ]);
    rounds.push({ taskId, vehicleId, cancelStatus: cancel.status });
    if (cancel.status === 409) {
      // 失敗の知らせが先に書き込まれたら、取り消しは断られる（DISPATCH-032）
      await eventually(async () => expect((await testDb().task.findUniqueOrThrow({ where: { id: taskId } })).status).toBe(TaskStatus.FAILED));
      orders.add('failure-first');
    } else {
      expect(cancel.status).toBe(200);
      // 取り消しが通ったときの読み込みの順番は、知らせの処理が全部終わってから見分け直す（下）。ここではくり返しを早めに終えるためだけに見る
      if (progressSeen(taskId)) orders.add('read-then-cancel');
    }
  }

  // 知らせの処理が全部終わったことを確かめる印：最後に、別の車両から別のタスクの進捗を送り、書き込まれるまで待つ
  await givenVehicle({ id: 'S045', status: VehicleStatus.RUNNING });
  await givenTask({ id: 'S045', title: '印', status: TaskStatus.ASSIGNED, assignedVehicleId: 'S045' });
  await world.vehicles.taskProgress('S045', { taskId: 'S045', status: TaskStatus.IN_PROGRESS, phase: 'TO_START' });
  await eventually(async () => expect(await testDb().taskHistory.count({ where: { taskId: 'S045' } })).toBe(1));

  // どの回も、どちらか片方の結果だけを持つ
  for (const { taskId, vehicleId, cancelStatus } of rounds) {
    const task = await testDb().task.findUniqueOrThrow({ where: { id: taskId }, include: { histories: true } });
    const statuses = task.histories.map((h) => h.status);
    const failureLogs = (await testDb().vehicleLog.findMany({ where: { vehicleId } })).filter((l) => l.message.includes('失敗しました'));
    if (cancelStatus === 200) {
      // タスクXは取り消し済みのままで、失敗にはならない。タスクの履歴に失敗は残らない
      expect(task.status).toBe(TaskStatus.CANCELLED);
      expect(statuses).toEqual([TaskStatus.CANCELLED]);
      expect(failureLogs).toEqual([]);
      if (progressSeen(taskId)) orders.add('read-then-cancel');
      else orders.add('cancel-first');
    } else {
      expect(task.status).toBe(TaskStatus.FAILED);
      expect(statuses).toEqual([TaskStatus.FAILED]);
    }
  }
  console.info(`[DISPATCH-045] 起きた順番: ${[...orders].join('・')}（${rounds.length} 回）`);
  // このシナリオの順番（知らせを読み込んだあと、書き込む前に取り消した）と、逆の順番（失敗が先）の両方が起きた
  expect(orders).toContain('read-then-cancel');
  expect(orders).toContain('failure-first');
}, 60000);

// 自動割り当て（「今すぐ割り当て」）と取り消しを同時に起こす。始めるずれを変えながら、両方の順番が起きるまでくり返す
test('DISPATCH-037・DISPATCH-038 自動割り当てと取り消しがほぼ同時に起きても、どちらかの順番の結果になる', async () => {
  await givenSetting('dispatch.auto_enabled', 'ON');
  const operator = await world.api.loginAs('OPERATOR');
  const vehicleId = 'A037';
  await givenVehicle({ id: vehicleId });
  const MAX_TRIES = 80;
  const rounds: { taskId: string; order: CancelRaceOrder }[] = [];
  const seen = new Set<CancelRaceOrder>();

  for (let i = 0; i < MAX_TRIES && !(seen.has('after-plan') && seen.has('assign-first')); i++) {
    const taskId = `X037-${i}`;
    const { order, cancel, histories } = await raceAutoDispatchAndCancel(operator, { vehicleId, taskId, i });
    rounds.push({ taskId, order });
    seen.add(order);
    // どちらの順番でも、取り消しは通り、タスクは取り消し済み・車両は待機中になる
    expect(cancel.status).toBe(200);
    const task = await testDb().task.findUniqueOrThrow({ where: { id: taskId } });
    expect(task.status).toBe(TaskStatus.CANCELLED);
    expect((await testDb().vehicle.findUniqueOrThrow({ where: { id: vehicleId } })).status).toBe(VehicleStatus.IDLE);
    if (order === 'assign-first') {
      // DISPATCH-038 タスクXは割り当て済みを経て取り消し済みになる
      expect(histories.map((h) => h.status)).toEqual([TaskStatus.ASSIGNED, TaskStatus.CANCELLED]);
      expect(cancel.body).toEqual({ message: MESSAGE_ABORTED });
    } else {
      // DISPATCH-037 自動割り当ての書き込みは通らない
      expect(histories.map((h) => h.status)).toEqual([TaskStatus.CANCELLED]);
      expect(task.assignedVehicleId).toBeNull();
      expect(cancel.body).toEqual({ message: MESSAGE_CANCELLED });
    }
  }

  // 車両に届いた命令を、回ごとに確かめる（backend が送った命令が全部届いてから）
  await world.flushCommands(operator);
  const sent = world.vehicles.commandsFor(vehicleId);
  for (const { taskId, order } of rounds) {
    const actions = sent.filter((c) => c.taskId === taskId).map((c) => c.type ?? c.action);
    if (order === 'assign-first') expect(actions).toEqual(['TASK_ASSIGN', 'CANCEL_TASK']); // DISPATCH-038 割り当ての命令と中止の命令が順に送られる
    else expect(actions).toEqual([]); // DISPATCH-037 車両Aには何も送られない
  }
  console.info(`[DISPATCH-037・038] 起きた順番: ${[...seen].join('・')}（${rounds.length} 回）`);
  // DISPATCH-037 の順番（車両を選んだあと、書き込む前に取り消した）と、DISPATCH-038 の順番（書き込んだ直後に取り消した）の両方が起きた
  expect(seen).toContain('after-plan');
  expect(seen).toContain('assign-first');
}, 60000);
