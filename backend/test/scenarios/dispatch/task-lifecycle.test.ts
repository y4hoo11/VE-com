// spec/dispatch/task-lifecycle.feature のシナリオ（@done の分と、今の動きを固定する @未確認 の分）のテスト。外の窓口（HTTP の API・MQTT・画面の Socket.IO・DB）だけを通す（docs/architecture.md の 16.1）
import { expect, test } from 'vitest';
import { TaskStatus, VehicleStatus } from '@prisma/client';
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

// @未確認：今の動きを固定する
test('DISPATCH-076 担当でない車両から届いた進捗は無視し、タスクは変わらない', async () => {
  await givenVehicle({ id: 'A076' });
  await givenVehicle({ id: 'B076' });
  await givenTask({ id: 'X076', status: TaskStatus.ASSIGNED, assignedVehicleId: 'A076' });

  await world.vehicles.publish('B076', 'task', { taskId: 'X076', status: 'IN_PROGRESS', phase: 'TO_START', progress: 10, message: '' });

  // 開発者向けの記録に警告が残ったことで、進捗を処理し終わったと分かる
  await eventually(() =>
    expect(world.devLog.records()).toContainEqual(expect.objectContaining({ level: 'warn', event: 'TASK_PROGRESS_IGNORED', vehicleId: 'B076', taskId: 'X076' })),
  );
  expect(await testDb().task.findUniqueOrThrow({ where: { id: 'X076' } })).toMatchObject({ status: TaskStatus.ASSIGNED, assignedVehicleId: 'A076' });
  expect(await testDb().taskHistory.count({ where: { taskId: 'X076' } })).toBe(0);
});
