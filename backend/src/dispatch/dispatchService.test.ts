// dispatch/dispatchService.test.ts（npm test -w backend）
// 割り当てを書き込むとき（車両をロックしたあと）の確かめ直しと、書き込んだあとに起きることを確かめる。
// DB は偽物。行ロック（FOR UPDATE）そのものが効くかは、本物の DB が要るのでここでは確かめない（本当に同時に起きたときは taskController.db.test.ts）
import { beforeEach, expect, test, vi } from 'vitest';
import { TaskStatus, VehicleStatus } from '@prisma/client';

const s = vi.hoisted(() => ({
  task: { id: 'X', title: 'タスクX', status: 'PENDING', assignedVehicleId: null as string | null, startLocation: 'Dock-A', targetLocation: 'Dock-B' },
  vehicle: { id: 'B', status: 'IDLE' },
  busyCount: 0,
  writes: [] as string[],
  history: [] as string[],
}));

vi.mock('../shared/config/database', () => {
  const tx = {
    $queryRaw: async () => [{ id: s.vehicle.id }],
    vehicle: {
      findUniqueOrThrow: async () => ({ ...s.vehicle }),
      update: async ({ data }: { data: { status: string } }) => {
        s.writes.push(`vehicle:${data.status}`);
        s.vehicle.status = data.status;
      },
    },
    task: {
      count: async () => s.busyCount,
      updateMany: async ({ where, data }: { where: { status: string }; data: { status: string; assignedVehicleId: string } }) => {
        if (s.task.status !== where.status) return { count: 0 };
        s.writes.push(`task:${data.status}`);
        Object.assign(s.task, data);
        return { count: 1 };
      },
      findUniqueOrThrow: async () => ({ ...s.task }),
    },
    taskHistory: { create: async ({ data }: { data: { note: string } }) => void s.history.push(data.note) },
  };
  return { prisma: { $transaction: async (fn: (t: typeof tx) => unknown) => fn(tx) } };
});
vi.mock('../shared/mqttService', () => ({ mqttService: { sendVehicleCommand: vi.fn() } }));
vi.mock('../shared/socketService', () => ({ socketService: { broadcastVehicleUpdate: vi.fn(), broadcastTasksChanged: vi.fn(), recordLog: vi.fn(async () => {}) } }));

import { AssignConflictError, dispatchService } from './dispatchService';
import { vehicleBlocker, type PlanVehicle } from './autoDispatchPlan';
import { mqttService } from '../shared/mqttService';

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, 'log').mockImplementation(() => {});
  s.task = { id: 'X', title: 'タスクX', status: TaskStatus.PENDING, assignedVehicleId: null, startLocation: 'Dock-A', targetLocation: 'Dock-B' };
  s.vehicle = { id: 'B', status: VehicleStatus.IDLE };
  s.busyCount = 0;
  s.writes = [];
  s.history = [];
});

test('DISPATCH-001 自動で割り当てたら、タスクを割り当て済み・車両を作業中にし、割り当ての命令を送り、履歴に理由を残す', async () => {
  await dispatchService.assignTask('X', 'B', { source: 'auto', reason: 'Dock-A まで約 5.0 m、電池 80%' });
  expect(s.task).toMatchObject({ status: TaskStatus.ASSIGNED, assignedVehicleId: 'B' });
  expect(s.vehicle.status).toBe(VehicleStatus.RUNNING);
  expect(mqttService.sendVehicleCommand).toHaveBeenCalledWith('B', {
    type: 'TASK_ASSIGN', taskId: 'X', taskTitle: 'タスクX', startLocation: 'Dock-A', targetLocation: 'Dock-B',
  });
  expect(s.history).toEqual(['自動割り当て: 車両 [B] にタスクが配車されました（Dock-A まで約 5.0 m、電池 80%）']);
});

test.each([
  ['自動割り当て', 'auto'],
  ['手動の割り当て', 'manual'],
] as const)('DISPATCH-022 割り当て済み・実行中のタスクを持つ車両には、%sでも割り当てない', async (_label, source) => {
  s.busyCount = 1; // 車両Bは、割り当て済みか実行中のタスクを持っている
  await expect(dispatchService.assignTask('X', 'B', { source })).rejects.toThrow(new AssignConflictError('この車両はほかのタスクを持っているため割り当てられません'));
  expect(s.writes).toEqual([]);
  expect(mqttService.sendVehicleCommand).not.toHaveBeenCalled();
});

test('DISPATCH-023 割り当てる直前に車両の状態が変わっていたら、割り当てない', async () => {
  s.vehicle.status = VehicleStatus.ERROR; // 選んだあと、書き込む前に異常停止中になった
  const check = (v: { status: string }) => (v.status === VehicleStatus.ERROR ? '異常停止中' : null);
  await expect(dispatchService.assignTask('X', 'B', { source: 'auto', check })).rejects.toThrow(AssignConflictError);
  expect(s.task.status).toBe(TaskStatus.PENDING);
  expect(s.writes).toEqual([]);
  expect(mqttService.sendVehicleCommand).not.toHaveBeenCalled();
});

test('DISPATCH-024 自動割り当てが書き込む前にタスクが取り消されたら、割り当てない', async () => {
  s.task.status = TaskStatus.CANCELLED; // オペレーターの取り消しが先に書き込まれた
  await expect(dispatchService.assignTask('X', 'B', { source: 'auto' })).rejects.toThrow(new AssignConflictError('このタスクは割り当て待ちではありません'));
  expect(s.task.status).toBe(TaskStatus.CANCELLED);
  expect(s.writes).toEqual([]);
  expect(mqttService.sendVehicleCommand).not.toHaveBeenCalled();
});

test.each([
  ['通信断', { status: VehicleStatus.OFFLINE }, {}, '通信断'],
  ['異常停止中', { status: VehicleStatus.ERROR }, {}, '異常停止中'],
  ['解除待ちの緊急停止がある', {}, { emergencyVehicleIds: new Set(['B']) }, '緊急停止が解除されていない'],
  ['手動操縦中', {}, { manualVehicleIds: new Set(['B']) }, '手動操縦中'],
  ['電池 19%（割り当てない電池残量 20%）', { batteryLevel: 19 }, {}, '電池残量が「割り当てない電池残量」（20%）未満'],
] as const)('DISPATCH-051 車両が %s なら、手動でも割り当てられない', async (_label, veh, extra, why) => {
  Object.assign(s.vehicle, veh);
  // 手動の割り当てと同じく、書き込む直前に vehicleBlocker で確かめる（taskController.ts の assignTask）
  const ctx = { battMin: 20, busyVehicleIds: new Set<string>(), manualVehicleIds: new Set<string>(), emergencyVehicleIds: new Set<string>(), ...extra };
  const check = (v: { status: string }) =>
    vehicleBlocker({ batteryLevel: 80, currentX: 0, currentY: 0, currentMapId: null, lastHeartbeat: null, ...v, ...veh } as PlanVehicle, ctx);
  await expect(dispatchService.assignTask('X', 'B', { source: 'manual', check })).rejects.toThrow(
    new AssignConflictError(`この車両は${why}のため割り当てられません`),
  );
  expect(s.task.status).toBe(TaskStatus.PENDING);
  expect(s.writes).toEqual([]);
  expect(mqttService.sendVehicleCommand).not.toHaveBeenCalled();
});

test('DISPATCH-051 車両がほかのタスクを持っているなら、手動でも割り当てられない', async () => {
  s.busyCount = 1;
  await expect(dispatchService.assignTask('X', 'B', { source: 'manual' })).rejects.toThrow(
    new AssignConflictError('この車両はほかのタスクを持っているため割り当てられません'),
  );
  expect(s.writes).toEqual([]);
});
