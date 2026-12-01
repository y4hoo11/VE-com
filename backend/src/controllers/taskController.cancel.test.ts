// controllers/taskController.cancel.test.ts（npm test -w backend）
// タスクの取り消し・中止（deleteTask）を、DB・通信を偽物に差し替えて確かめる（spec/dispatch/cancel-task.feature）。
// 行ロック（FOR UPDATE）そのものが効くかは本物の DB が要るので、ここでは「どちらが先に書き込んだか」の2通りだけを確かめる（本当に同時に起きたときは taskController.cancel.db.test.ts）
import { beforeEach, expect, test, vi } from 'vitest';
import type { Request, Response } from 'express';
import { LogLevel, Role, TaskStatus, VehicleStatus } from '@prisma/client';

type FakeTask = { id: string; title: string; status: TaskStatus; assignedVehicleId: string | null; startLocation: string; targetLocation: string; completedAt: Date | null };

const s = vi.hoisted(() => ({
  tasks: [] as FakeTask[],
  vehicles: [] as { id: string; status: string }[],
  history: [] as { taskId: string; status: string; note: string }[],
  connected: true,
}));

vi.mock('../config/database', () => {
  const tx = {
    $queryRaw: async (_q: TemplateStringsArray, id: string) => s.vehicles.filter((v) => v.id === id).map((v) => ({ id: v.id })),
    task: {
      findUnique: async ({ where }: { where: { id: string } }) => {
        const t = s.tasks.find((x) => x.id === where.id);
        return t ? { ...t } : null;
      },
      findUniqueOrThrow: async ({ where }: { where: { id: string } }) => ({ ...s.tasks.find((x) => x.id === where.id)! }),
      update: async ({ where, data }: { where: { id: string }; data: Partial<FakeTask> }) => {
        Object.assign(s.tasks.find((x) => x.id === where.id)!, data);
      },
      updateMany: async ({ where, data }: { where: { id: string; status: string }; data: Partial<FakeTask> }) => {
        const t = s.tasks.find((x) => x.id === where.id && x.status === where.status);
        if (!t) return { count: 0 };
        Object.assign(t, data);
        return { count: 1 };
      },
      count: async ({ where }: { where: { assignedVehicleId: string; id?: { not: string }; status: { in: string[] } } }) =>
        s.tasks.filter((t) => t.assignedVehicleId === where.assignedVehicleId && t.id !== where.id?.not && where.status.in.includes(t.status)).length,
    },
    vehicle: {
      findUnique: async ({ where }: { where: { id: string } }) => s.vehicles.find((v) => v.id === where.id) ?? null,
      findUniqueOrThrow: async ({ where }: { where: { id: string } }) => ({ ...s.vehicles.find((v) => v.id === where.id)! }),
      update: async ({ where, data }: { where: { id: string }; data: { status: string } }) => {
        s.vehicles.find((v) => v.id === where.id)!.status = data.status;
      },
    },
    taskHistory: { create: async ({ data }: { data: { taskId: string; status: string; note: string } }) => void s.history.push(data) },
  };
  return { prisma: { $transaction: async (fn: (t: typeof tx) => unknown) => fn(tx) } };
});
vi.mock('../services/mqttService', () => ({ mqttService: { sendVehicleCommand: vi.fn(), isConnected: vi.fn(() => s.connected) } }));
vi.mock('../services/socketService', () => ({
  socketService: { recordLog: vi.fn(async () => {}), broadcastVehicleUpdate: vi.fn(), broadcastTasksChanged: vi.fn() },
}));
vi.mock('../services/dispatchTrigger', () => ({ requestDispatch: vi.fn() }));
// deleteTask は使わない、ほかの関数のための import（読み込みで動き出さないように空にする）
vi.mock('../services/manualDriveService', () => ({ manualDriveService: {} }));
vi.mock('../services/emergencyState', () => ({ emergencyState: {} }));
vi.mock('../services/autoDispatchService', () => ({ autoDispatchService: {} }));
vi.mock('../services/autoDispatchPlan', () => ({ vehicleBlocker: vi.fn() }));
vi.mock('./settingsController', () => ({ loadOpsSettings: vi.fn() }));

import { deleteTask } from './taskController';
import { AssignConflictError, dispatchService } from '../services/dispatchService';
import { mqttService } from '../services/mqttService';
import { socketService } from '../services/socketService';
import { requestDispatch } from '../services/dispatchTrigger';
import { requireRole } from '../middleware/auth';

const task = (status: TaskStatus, assignedVehicleId: string | null = null): FakeTask => ({
  id: 'X', title: 'タスクX', status, assignedVehicleId, startLocation: 'Dock-A', targetLocation: 'Dock-B', completedAt: null,
});

async function cancel(id = 'X') {
  const res = { statusCode: 200, body: undefined as unknown, status(c: number) { this.statusCode = c; return this; }, json(b: unknown) { this.body = b; return this; } };
  const req = { params: { id }, body: {}, query: {}, user: { id: 'u1', username: 'オペ太郎', role: Role.OPERATOR } };
  await deleteTask(req as unknown as Request, res as unknown as Response);
  return res as { statusCode: number; body: { message?: string; warning?: string; error?: string } };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, 'log').mockImplementation(() => {});
  s.tasks = [];
  s.vehicles = [];
  s.history = [];
  s.connected = true;
});

test('DISPATCH-030 割り当て待ちのタスクを取り消すと、車両には何も送らずに取り消す', async () => {
  s.tasks = [task(TaskStatus.PENDING)];
  const before = Date.now();
  const res = await cancel();
  expect(s.tasks[0].status).toBe(TaskStatus.CANCELLED);
  expect(s.tasks[0].completedAt!.getTime()).toBeGreaterThanOrEqual(before);
  expect(s.history).toEqual([{ taskId: 'X', status: TaskStatus.CANCELLED, note: 'タスク「タスクX」がキャンセルされました（操作: オペ太郎）' }]);
  expect(mqttService.sendVehicleCommand).not.toHaveBeenCalled();
  expect(res.statusCode).toBe(200);
  expect(res.body).toEqual({ message: 'タスクをキャンセル（削除）しました' });
});

test.each([TaskStatus.ASSIGNED, TaskStatus.IN_PROGRESS])(
  'DISPATCH-031 %s のタスクを取り消すと、車両に中止の命令を送り、車両を待機中に戻す',
  async (status) => {
    s.tasks = [task(status, 'A')];
    s.vehicles = [{ id: 'A', status: VehicleStatus.RUNNING }];
    const before = Date.now();
    const res = await cancel();
    expect(s.tasks[0].status).toBe(TaskStatus.CANCELLED);
    expect(s.tasks[0].completedAt!.getTime()).toBeGreaterThanOrEqual(before);
    expect(mqttService.sendVehicleCommand).toHaveBeenCalledWith('A', { action: 'CANCEL_TASK', taskId: 'X' });
    expect(s.vehicles[0].status).toBe(VehicleStatus.IDLE);
    expect(socketService.recordLog).toHaveBeenCalledWith('A', LogLevel.WARN, 'タスク [タスクX] を中止しました（CANCEL_TASK, 操作: オペ太郎）');
    expect(requestDispatch).toHaveBeenCalled();
    expect(res.body).toEqual({ message: 'タスクを中止しました' });
  },
);

test.each([TaskStatus.COMPLETED, TaskStatus.FAILED, TaskStatus.CANCELLED])('DISPATCH-032 %s のタスクは取り消せない', async (status) => {
  s.tasks = [task(status, 'A')];
  s.vehicles = [{ id: 'A', status: VehicleStatus.IDLE }];
  const res = await cancel();
  expect(res.statusCode).toBe(409);
  expect(res.body).toEqual({ error: '既に完了・失敗・キャンセル済みのタスクです' });
  expect(s.tasks[0]).toEqual(task(status, 'A'));
  expect(s.history).toEqual([]);
  expect(mqttService.sendVehicleCommand).not.toHaveBeenCalled();
});

test.each([VehicleStatus.ERROR, VehicleStatus.OFFLINE])('DISPATCH-033 車両が %s なら、タスクを中止しても車両の状態は変えない', async (vehicleStatus) => {
  s.tasks = [task(TaskStatus.ASSIGNED, 'A')];
  s.vehicles = [{ id: 'A', status: vehicleStatus }];
  await cancel();
  expect(s.tasks[0].status).toBe(TaskStatus.CANCELLED);
  expect(mqttService.sendVehicleCommand).toHaveBeenCalledWith('A', { action: 'CANCEL_TASK', taskId: 'X' });
  expect(s.vehicles[0].status).toBe(vehicleStatus);
});

test('DISPATCH-034 運行管理システムが車両との通信網につながっていなくても、取り消しは記録し、警告を返す', async () => {
  s.tasks = [task(TaskStatus.IN_PROGRESS, 'A')];
  s.vehicles = [{ id: 'A', status: VehicleStatus.RUNNING }];
  s.connected = false;
  const res = await cancel();
  expect(s.tasks[0].status).toBe(TaskStatus.CANCELLED);
  expect(res.statusCode).toBe(200);
  expect(res.body.warning).toBe('車両との通信網につながっていないため、中止の命令がまだ車両に届いていません');
});

test('DISPATCH-035 存在しないタスクを取り消そうとすると、404 を返す', async () => {
  const res = await cancel('nothing');
  expect(res.statusCode).toBe(404);
  expect(res.body).toEqual({ error: 'タスクが見つかりません' });
});

test('DISPATCH-036 閲覧者は取り消せない', async () => {
  // routes/index.ts の DELETE /tasks/:id は canOperate = requireRole(ADMIN, OPERATOR) を通す
  const canOperate = requireRole(Role.ADMIN, Role.OPERATOR);
  const res = { statusCode: 200, body: undefined as unknown, status(c: number) { this.statusCode = c; return this; }, json(b: unknown) { this.body = b; return this; } };
  const next = vi.fn();
  canOperate({ user: { id: 'v', username: '閲覧者', role: Role.VIEWER } } as unknown as Request, res as unknown as Response, next);
  expect(next).not.toHaveBeenCalled();
  expect(res.statusCode).toBe(403);
  expect(res.body).toEqual({ error: 'この操作を行う権限がありません' });
});

test('DISPATCH-037 自動割り当てが書き込む前に取り消したら、車両には何も送らない', async () => {
  s.tasks = [task(TaskStatus.PENDING)];
  s.vehicles = [{ id: 'A', status: VehicleStatus.IDLE }];
  await cancel();
  await expect(dispatchService.assignTask('X', 'A', { source: 'auto' })).rejects.toBeInstanceOf(AssignConflictError);
  expect(s.tasks[0]).toMatchObject({ status: TaskStatus.CANCELLED, assignedVehicleId: null });
  expect(s.vehicles[0].status).toBe(VehicleStatus.IDLE);
  expect(mqttService.sendVehicleCommand).not.toHaveBeenCalled();
});

test('DISPATCH-038 自動割り当てが書き込んだ直後に取り消したら、割り当ての命令のあとに中止の命令を送る', async () => {
  s.tasks = [task(TaskStatus.PENDING)];
  s.vehicles = [{ id: 'A', status: VehicleStatus.IDLE }];
  await dispatchService.assignTask('X', 'A', { source: 'auto' });
  await cancel();
  expect(s.history.map((h) => h.status)).toEqual([TaskStatus.ASSIGNED, TaskStatus.CANCELLED]);
  expect(s.tasks[0].status).toBe(TaskStatus.CANCELLED);
  const sent = vi.mocked(mqttService.sendVehicleCommand).mock.calls;
  expect(sent.map(([id, cmd]) => [id, (cmd as { type?: string; action?: string }).type ?? (cmd as { action?: string }).action])).toEqual([
    ['A', 'TASK_ASSIGN'],
    ['A', 'CANCEL_TASK'],
  ]);
});
