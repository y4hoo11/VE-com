// spec/dispatch/task-lifecycle.feature のシナリオ（@done の分）のテスト。外の窓口（HTTP の API・MQTT・画面の Socket.IO・DB）だけを通す（docs/architecture.md の 16.1）
import { expect, test } from 'vitest';
import { TaskStatus, VehicleStatus } from '@prisma/client';
import { givenSetting, givenTask, givenVehicle, setupScenario, testDb, type ApiClient } from '../../support';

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
    reason: '緊急停止が解除されていない',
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
    reason: 'ほかのタスクを持っている',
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
