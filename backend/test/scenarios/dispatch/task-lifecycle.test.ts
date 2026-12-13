// spec/dispatch/task-lifecycle.feature のシナリオ（@done の分と、今の動きを固定する @未確認 の分）のテスト。外の窓口（HTTP の API・MQTT・画面の Socket.IO・DB）だけを通す（docs/architecture.md の 16.1）
import { expect, test } from 'vitest';
import { LogLevel, TaskStatus, VehicleStatus } from '@prisma/client';
import { eventually, givenSetting, givenTask, givenVehicle, setupScenario, testDb, type ApiClient } from '../../support';
import { startAssignHeldAtVehicle } from './races';

const world = setupScenario();

// Background
const BATT_MIN_PCT = 20; // 割り当てない電池残量

type Row = {
  state: string;
  reason: string;
  key: string;
  /** 車両Aを <状態> にする */
  given: (vehicleId: string, operator: ApiClient) => Promise<unknown>;
};

const rows: Row[] = [
  { state: '通信断', reason: '通信断', key: 'offline', given: (id) => givenVehicle({ id, status: VehicleStatus.OFFLINE }) },
  { state: '異常停止中', reason: '異常停止中', key: 'error', given: (id) => givenVehicle({ id, status: VehicleStatus.ERROR }) },
  {
    state: '解除待ちの緊急停止がある',
    reason: '緊急停止の解除待ち',
    key: 'estop',
    // 画面から緊急停止を押した直後（車両から異常停止中が返ってくる前。車両の状態はまだ待機中）
    given: async (id, operator) => {
      await givenVehicle({ id });
      const screen = await world.openScreen(operator);
      expect(await screen.emit('manual_emergency_stop', { vehicleId: id })).toEqual({ ok: true });
      await world.vehicles.waitForCommand(id, (c) => c.action === 'EMERGENCY_STOP');
      expect((await testDb().vehicle.findUniqueOrThrow({ where: { id } })).status).toBe(VehicleStatus.IDLE);
    },
  },
  {
    state: '割り当て済みのタスクを持っている',
    reason: 'ほかのタスクの担当中',
    key: 'busy',
    given: async (id) => {
      await givenVehicle({ id });
      await givenTask({ id: `Z051-${id}`, status: TaskStatus.ASSIGNED, assignedVehicleId: id });
    },
  },
  {
    state: '手動操縦中',
    reason: '手動操縦中',
    key: 'manual',
    // 画面で「操縦を始める」を押した
    given: async (id, operator) => {
      await givenVehicle({ id });
      const screen = await world.openScreen(operator);
      expect(await screen.emit('manual_drive_start', { vehicleId: id })).toEqual({ ok: true });
    },
  },
  {
    state: `電池 19%（割り当てない電池残量 ${BATT_MIN_PCT}%）`,
    reason: `電池残量が「割り当てない電池残量」（${BATT_MIN_PCT}%）未満`,
    key: 'battery',
    given: (id) => givenVehicle({ id, batteryLevel: 19 }),
  },
];

test.each(rows)('DISPATCH-051 車両が $state なら、手動でも割り当てられない', async ({ reason, key, given }) => {
  await givenSetting('ops.batt_min', String(BATT_MIN_PCT));
  const operator = await world.api.loginAs('OPERATOR');
  const vehicleId = `A051-${key}`;
  const taskX = `X051-${key}`;
  // Given タスクXが割り当て待ちである。車両Aは <状態> である
  await givenTask({ id: taskX, title: 'タスクX', startLocation: 'Dock-A', targetLocation: 'Dock-B' });
  await given(vehicleId, operator);
  const vehicleBefore = await testDb().vehicle.findUniqueOrThrow({ where: { id: vehicleId } });

  // When オペレーターがタスクXを車両Aに割り当てる
  const res = await operator.post('/tasks/assign', { taskId: taskX, vehicleId });

  // 「この車両は<理由>のため割り当てられません」と断られ、何も変わらない
  expect(res.status).toBe(409);
  expect(res.body).toEqual({ error: `この車両は${reason}のため割り当てられません` });
  const task = await testDb().task.findUniqueOrThrow({ where: { id: taskX } });
  expect(task).toMatchObject({ status: TaskStatus.PENDING, assignedVehicleId: null });
  expect(await testDb().taskHistory.count({ where: { taskId: taskX } })).toBe(0);
  expect((await testDb().vehicle.findUniqueOrThrow({ where: { id: vehicleId } })).status).toBe(vehicleBefore.status);
  await world.flushCommands(operator);
  expect(world.vehicles.commandsFor(vehicleId).filter((c) => c.type === 'TASK_ASSIGN')).toEqual([]);
});

// 書き込む直前の確かめ直し：割り当てる前の確かめを通ったあと、backend が車両の行のロックで待っている間に、車両Aが <状態> になる。
// テストが車両の行をロックして backend を止め、ロックの中で車両Aを <状態> にしてから放す（taskController.ts の assignTask が渡す check）
test.each([
  { state: '異常停止中', reason: '異常停止中', key: 'error', change: { status: VehicleStatus.ERROR } },
  { state: '通信断', reason: '通信断', key: 'offline', change: { status: VehicleStatus.OFFLINE } },
  {
    state: `電池 19%（割り当てない電池残量 ${BATT_MIN_PCT}%）`,
    reason: `電池残量が「割り当てない電池残量」（${BATT_MIN_PCT}%）未満`,
    key: 'battery',
    change: { batteryLevel: 19 },
  },
])('DISPATCH-051 割り当てる直前に車両が $state になったら、手動でも割り当てられない', async ({ reason, key, change }) => {
  await givenSetting('ops.batt_min', String(BATT_MIN_PCT));
  const operator = await world.api.loginAs('OPERATOR');
  const vehicleId = `A051-late-${key}`;
  const taskX = `X051-late-${key}`;
  // Given タスクXが割り当て待ちである。車両Aは待機中
  await givenTask({ id: taskX, title: 'タスクX', startLocation: 'Dock-A', targetLocation: 'Dock-B' });
  await givenVehicle({ id: vehicleId });

  // When オペレーターがタスクXを車両Aに割り当てる（backend は車両Aのロックで待つ）。その間に車両Aが <状態> になる
  const { lock, pending } = await startAssignHeldAtVehicle(vehicleId, () => operator.post('/tasks/assign', { taskId: taskX, vehicleId }));
  await lock.commit((tx) => tx.vehicle.update({ where: { id: vehicleId }, data: change }));
  const res = await pending;

  // 「この車両は<理由>のため割り当てられません」と断られ、何も変わらない
  expect(res.status).toBe(409);
  expect(res.body).toEqual({ error: `この車両は${reason}のため割り当てられません` });
  const task = await testDb().task.findUniqueOrThrow({ where: { id: taskX } });
  expect(task).toMatchObject({ status: TaskStatus.PENDING, assignedVehicleId: null });
  expect(await testDb().taskHistory.count({ where: { taskId: taskX } })).toBe(0);
  expect((await testDb().task.findMany({ where: { assignedVehicleId: vehicleId } })).length).toBe(0);
  await world.flushCommands(operator);
  expect(world.vehicles.commandsFor(vehicleId).filter((c) => c.type === 'TASK_ASSIGN')).toEqual([]);
});

const unknownRows: { task: string; taskStatus: TaskStatus; sent: string; status: unknown }[] = [
  { task: '割り当て済み', taskStatus: TaskStatus.ASSIGNED, sent: '入っていない', status: undefined },
  { task: '割り当て済み', taskStatus: TaskStatus.ASSIGNED, sent: '知らない値（PAUSED）', status: 'PAUSED' },
  { task: '割り当て済み', taskStatus: TaskStatus.ASSIGNED, sent: '割り当て待ち', status: 'PENDING' },
  { task: '実行中', taskStatus: TaskStatus.IN_PROGRESS, sent: '入っていない', status: undefined },
  { task: '実行中', taskStatus: TaskStatus.IN_PROGRESS, sent: '知らない値（PAUSED）', status: 'PAUSED' },
  { task: '実行中', taskStatus: TaskStatus.IN_PROGRESS, sent: '割り当て待ち', status: 'PENDING' },
  { task: '実行中', taskStatus: TaskStatus.IN_PROGRESS, sent: '割り当て済み', status: 'ASSIGNED' },
];

test.each(unknownRows.map((r, i) => ({ ...r, i })))(
  'DISPATCH-078 $task のタスクに、状態が $sent の進捗が届いたら、無視して開発者向けの記録に TASK_PROGRESS_UNKNOWN を残す',
  async ({ taskStatus, status, i }) => {
    const vehicleId = `A078${i}`;
    const taskId = `X078${i}`;
    await givenVehicle({ id: vehicleId, status: taskStatus === TaskStatus.IN_PROGRESS ? VehicleStatus.RUNNING : VehicleStatus.IDLE });
    await givenTask({ id: taskId, status: taskStatus, assignedVehicleId: vehicleId });

    const message: Record<string, unknown> = { taskId, phase: 'TO_START', progress: 10, message: '' };
    if (status !== undefined) message.status = status;
    await world.vehicles.publish(vehicleId, 'task', message);

    // 開発者向けの記録に警告が残ったことで、進捗を処理し終わったと分かる
    await eventually(() =>
      expect(world.devLog.records()).toContainEqual(
        expect.objectContaining({ level: 'warn', event: 'TASK_PROGRESS_UNKNOWN', vehicleId, taskId, detail: { status: typeof status === 'string' ? status : null } }),
      ),
    );
    expect((await testDb().task.findUniqueOrThrow({ where: { id: taskId } })).status).toBe(taskStatus);
    expect(await testDb().taskHistory.count({ where: { taskId } })).toBe(0);
    expect(await testDb().vehicleLog.count({ where: { vehicleId } })).toBe(0);
  },
);

test('DISPATCH-076 担当でない車両から届いた進捗は無視し、タスクは変わらない', async () => {
  // Given タスクXは車両Aに割り当てられている
  await givenVehicle({ id: 'A076' });
  await givenVehicle({ id: 'B076' });
  const given = await givenTask({ id: 'X076', status: TaskStatus.ASSIGNED, assignedVehicleId: 'A076' });

  // When 車両Bから、タスクXの進捗が届く
  await world.vehicles.publish('B076', 'task', { taskId: 'X076', status: 'IN_PROGRESS', phase: 'TO_START', progress: 10, message: '' });

  // Then 開発者向けの記録に TASK_PROGRESS_IGNORED（warn。車両B・タスクX 付き）が残る（残ったことで、進捗を処理し終わったと分かる）
  await eventually(() =>
    expect(world.devLog.records()).toContainEqual(expect.objectContaining({ level: 'warn', event: 'TASK_PROGRESS_IGNORED', vehicleId: 'B076', taskId: 'X076' })),
  );
  // 無視し、タスクXは変わらない（履歴も車両の記録も増えない）
  expect(await testDb().task.findUniqueOrThrow({ where: { id: 'X076' } })).toEqual(given);
  expect(await testDb().taskHistory.count({ where: { taskId: 'X076' } })).toBe(0);
  expect(await testDb().vehicleLog.count({ where: { vehicleId: { in: ['A076', 'B076'] } } })).toBe(0);
});

// ---- 手で終えたら、取り消しと同じく中止の命令を送る（DISPATCH-103〜107）----
const ABORT_ACK_TIMEOUT_MS = 5000;
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
const logsOf = async (vehicleId: string) =>
  (await testDb().vehicleLog.findMany({ where: { vehicleId }, orderBy: { id: 'asc' } })).map((l) => ({ level: l.logLevel, message: l.message }));

/** オペレーターがタスクの状態を手で変える（画面のタスク一覧と同じ API） */
async function finishByHand(operator: ApiClient, taskId: string, status: TaskStatus) {
  const before = new Date();
  const res = await operator.patch(`/tasks/${taskId}`, { status });
  expect(res.status).toBe(200);
  return before;
}

const VEHICLE_STATES = [
  { vehicle: VehicleStatus.RUNNING, after: VehicleStatus.IDLE },
  { vehicle: VehicleStatus.ERROR, after: VehicleStatus.ERROR },
  { vehicle: VehicleStatus.OFFLINE, after: VehicleStatus.OFFLINE },
];
/** 手で終えて、中止の命令と車両の状態を確かめる */
async function expectFinishedByHand({ id, task, to, vehicle, after }: { id: string; task: TaskStatus; to: TaskStatus; vehicle: VehicleStatus; after: VehicleStatus }) {
  const key = `${id}-${task}-${vehicle}`;
  const vehicleId = `A${key}`;
  const taskId = `X${key}`;
  await givenVehicle({ id: vehicleId, status: vehicle });
  await givenTask({ id: taskId, title: 'タスクX', status: task, assignedVehicleId: vehicleId, ...(task === TaskStatus.IN_PROGRESS ? { startedAt: new Date() } : {}) });
  const operator = await world.api.loginAs('OPERATOR');

  const before = await finishByHand(operator, taskId, to);

  // タスクXの状態は <終えた状態> になり、終了日時に今の時刻が入る
  const saved = await testDb().task.findUniqueOrThrow({ where: { id: taskId } });
  expect(saved.status).toBe(to);
  expect(saved.completedAt!.getTime()).toBeGreaterThanOrEqual(before.getTime());
  // 車両Aに中止の命令（タスクXの ID）が送られる
  expect(await world.vehicles.waitForCommand(vehicleId, (c) => c.action === 'CANCEL_TASK')).toEqual({ action: 'CANCEL_TASK', taskId });
  // 車両Aの状態は <あとの車両の状態> になる
  expect((await testDb().vehicle.findUniqueOrThrow({ where: { id: vehicleId } })).status).toBe(after);
}

test.each(VEHICLE_STATES)('DISPATCH-103 実行中のタスクを手で完了にしたら、車両に中止の命令を送り、$vehicle の車両は $after になる', (v) =>
  expectFinishedByHand({ id: '103', task: TaskStatus.IN_PROGRESS, to: TaskStatus.COMPLETED, ...v }),
);

test.each([TaskStatus.ASSIGNED, TaskStatus.IN_PROGRESS].flatMap((task) => VEHICLE_STATES.map((v) => ({ task, ...v }))))(
  'DISPATCH-104 $task のタスクを手で失敗にしたら、車両に中止の命令を送り、$vehicle の車両は $after になる',
  (c) => expectFinishedByHand({ id: '104', to: TaskStatus.FAILED, ...c }),
);

/** Given タスクXを手で <終えた状態> にし、車両Aに中止の命令を送った */
async function givenFinishedByHand(vehicleId: string, taskId: string, to: TaskStatus) {
  await givenVehicle({ id: vehicleId, status: VehicleStatus.RUNNING });
  await givenTask({ id: taskId, title: 'タスクX', status: TaskStatus.IN_PROGRESS, assignedVehicleId: vehicleId, startedAt: new Date() });
  const operator = await world.api.loginAs('OPERATOR');
  await finishByHand(operator, taskId, to);
  await world.vehicles.waitForCommand(vehicleId, (c) => c.action === 'CANCEL_TASK' && c.taskId === taskId);
  return operator;
}
const progressOf = (vehicleId: string, taskId: string, status: TaskStatus) =>
  world.vehicles.taskProgress(vehicleId, { taskId, status, phase: 'TO_TARGET', progress: 50, message: '' });

test.each([TaskStatus.COMPLETED, TaskStatus.FAILED])('DISPATCH-105 手で %s にしたあと、車両から中止の知らせが届いたら、受け取れたとして記録する', async (to) => {
  const vehicleId = `A105-${to}`;
  const taskId = `X105-${to}`;
  await givenFinishedByHand(vehicleId, taskId, to);
  await pause(3000);

  await progressOf(vehicleId, taskId, TaskStatus.CANCELLED);

  await eventually(async () => expect(await logsOf(vehicleId)).toContainEqual({ level: LogLevel.INFO, message: `車両 ${vehicleId} がタスク [タスクX] の中止を受け取りました` }));
  expect((await testDb().task.findUniqueOrThrow({ where: { id: taskId } })).status).toBe(to);
}, 10000);

test.each([TaskStatus.COMPLETED, TaskStatus.FAILED])(
  'DISPATCH-106 手で %s にしたあと、中止の命令から 5000 ミリ秒、受け取りが確かめられなければ、車両の記録に警告を残す（画面に出し続けるのはまだ）',
  async (to) => {
    const vehicleId = `A106-${to}`;
    const taskId = `X106-${to}`;
    const operator = await givenFinishedByHand(vehicleId, taskId, to);
    const screen = await world.openScreen(operator);
    const message = `タスク [タスクX] の中止が、車両 ${vehicleId} に届いていません`;

    expect(await screen.waitForEvent<Record<string, unknown>>('log:new', (p) => p.vehicleId === vehicleId && p.message === message, ABORT_ACK_TIMEOUT_MS + 2000)).toMatchObject({ level: 'WARN' });
    expect(await logsOf(vehicleId)).toContainEqual({ level: LogLevel.WARN, message });
  },
  20000,
);

test.each([TaskStatus.COMPLETED, TaskStatus.FAILED])('DISPATCH-107 手で %s にしたのに、6000 ミリ秒後にその車両がタスクを進めていたら、異常として緊急停止の命令を送る', async (to) => {
  const vehicleId = `A107-${to}`;
  const taskId = `X107-${to}`;
  const operator = await givenFinishedByHand(vehicleId, taskId, to);
  const screen = await world.openScreen(operator);
  await pause(6000);

  await progressOf(vehicleId, taskId, TaskStatus.IN_PROGRESS);

  const message = `車両 ${vehicleId} が、終えたタスク [タスクX] を進めています`;
  expect(await screen.waitForEvent<Record<string, unknown>>('log:new', (p) => p.vehicleId === vehicleId && p.message === message)).toMatchObject({ level: 'ERROR' });
  await eventually(async () => expect(await logsOf(vehicleId)).toContainEqual({ level: LogLevel.ERROR, message }));
  await world.vehicles.waitForCommand(vehicleId, (c) => c.action === 'EMERGENCY_STOP');
  expect((await testDb().task.findUniqueOrThrow({ where: { id: taskId } })).status).toBe(to);
}, 20000);

test('DISPATCH-107 手で終えてから 5000 ミリ秒のうちに届いた実行中の知らせは、行き違いとして無視する', async () => {
  await givenFinishedByHand('A107-early', 'X107-early', TaskStatus.COMPLETED);
  await pause(3000);
  const logsBefore = await logsOf('A107-early');

  await progressOf('A107-early', 'X107-early', TaskStatus.IN_PROGRESS);
  await pause(1000);

  expect((await testDb().task.findUniqueOrThrow({ where: { id: 'X107-early' } })).status).toBe(TaskStatus.COMPLETED);
  expect(await logsOf('A107-early')).toEqual(logsBefore);
  expect(world.vehicles.commandsFor('A107-early').filter((c) => c.action === 'EMERGENCY_STOP')).toEqual([]);
}, 10000);
