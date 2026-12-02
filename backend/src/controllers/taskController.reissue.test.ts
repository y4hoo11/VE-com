// controllers/taskController.reissue.test.ts（npm test -w backend）
// spec/dispatch/reissue-task.feature。DB・通信は偽物。閲覧者を実際のルートで断ることは taskController.db.test.ts
import type { Request, Response } from 'express';
import { beforeEach, expect, test, vi } from 'vitest';
import { Role, TaskStatus } from '@prisma/client';

type FakeTask = {
  id: string; title: string; status: string; assignedVehicleId: string | null; startLocation: string | null; targetLocation: string | null;
  priority: number; scheduledAt: Date | null; autoAssign: boolean; createdByUserId: string | null; reissuedFromTaskId?: string | null;
};

const s = vi.hoisted(() => ({
  tasks: [] as FakeTask[],
  history: [] as { taskId: string; status: string; note: string }[],
}));

vi.mock('../config/database', () => {
  const task = {
    // 本物と同じく、id か reissuedFromTaskId（一意）で1件を探す
    findUnique: async ({ where }: { where: { id?: string; reissuedFromTaskId?: string } }) =>
      s.tasks.find((t) => (where.id !== undefined ? t.id === where.id : t.reissuedFromTaskId === where.reissuedFromTaskId)) ?? null,
    create: async ({ data }: { data: Omit<FakeTask, 'id' | 'assignedVehicleId'> }) => {
      // reissuedFromTaskId は一意（本物の DB の制約と同じく、重なれば P2002）
      if (data.reissuedFromTaskId && s.tasks.some((t) => t.reissuedFromTaskId === data.reissuedFromTaskId)) {
        const { Prisma } = await import('@prisma/client');
        throw new Prisma.PrismaClientKnownRequestError('Unique constraint failed', { code: 'P2002', clientVersion: 'test' });
      }
      const t = { id: `NEW${s.tasks.length}`, assignedVehicleId: null, ...data };
      s.tasks.push(t);
      return t;
    },
  };
  const taskHistory = { create: async ({ data }: { data: { taskId: string; status: string; note: string } }) => void s.history.push(data) };
  return { prisma: { task, taskHistory, $transaction: async (fn: (tx: unknown) => unknown) => fn({ task, taskHistory }) } };
});
vi.mock('../services/mqttService', () => ({ mqttService: { sendVehicleCommand: vi.fn(), isConnected: () => true } }));
vi.mock('../services/socketService', () => ({ socketService: { broadcastTasksChanged: vi.fn(), broadcastVehicleUpdate: vi.fn(), recordLog: vi.fn() } }));
vi.mock('../services/dispatchTrigger', () => ({ requestDispatch: vi.fn() }));
vi.mock('../services/manualDriveService', () => ({ manualDriveService: {} }));
vi.mock('../services/emergencyState', () => ({ emergencyState: {} }));
vi.mock('../services/autoDispatchService', () => ({ autoDispatchService: {} }));

import { reissueTask } from './taskController';
import { requestDispatch } from '../services/dispatchTrigger';

const OPERATOR = { id: 'u-op', username: 'オペ太郎', role: Role.OPERATOR };
const SCHEDULED = new Date('2026-12-10T09:00:00+09:00');

const taskX = (status: TaskStatus): FakeTask => ({
  id: 'X', title: '部品運搬', status, assignedVehicleId: 'A', startLocation: 'Dock-A', targetLocation: 'Dock-B',
  priority: 4, scheduledAt: SCHEDULED, autoAssign: true, createdByUserId: 'someone-else',
});

async function reissue(id = 'X') {
  const res = { statusCode: 200, body: undefined as unknown, status(c: number) { this.statusCode = c; return this; }, json(b: unknown) { this.body = b; return this; } };
  const req = { params: { id }, body: {}, query: {}, user: OPERATOR };
  await reissueTask(req as unknown as Request, res as unknown as Response);
  return res as { statusCode: number; body: FakeTask & { error?: string } };
}

beforeEach(() => {
  vi.clearAllMocks();
  s.tasks = [];
  s.history = [];
});

test.each([TaskStatus.FAILED, TaskStatus.CANCELLED])('DISPATCH-120 %s のタスクを再発行すると、同じ中身の新しいタスクを割り当て待ちで作る', async (state) => {
  s.tasks.push(taskX(state));
  const before = { ...s.tasks[0] };

  const res = await reissue();

  expect(res.statusCode).toBe(201);
  const y = s.tasks.find((t) => t.id !== 'X')!;
  expect(res.body.id).toBe(y.id);
  expect(y).toMatchObject({
    status: TaskStatus.PENDING, assignedVehicleId: null,
    title: '部品運搬', startLocation: 'Dock-A', targetLocation: 'Dock-B', priority: 4, scheduledAt: SCHEDULED, autoAssign: true,
    createdByUserId: 'u-op', reissuedFromTaskId: 'X',
  });
  expect(s.history).toEqual([{ taskId: y.id, status: TaskStatus.PENDING, note: 'タスク「部品運搬」から再発行しました（操作: オペ太郎）' }]);
  // 元のタスクは変わらず、履歴も増えない
  expect(s.tasks.find((t) => t.id === 'X')).toEqual(before);
  expect(s.history.filter((h) => h.taskId === 'X')).toEqual([]);
  // 割り当て待ちのタスクができたので、見回りを待たずに自動割り当てを頼む
  expect(requestDispatch).toHaveBeenCalled();
});

test('DISPATCH-120 自動割り当ての対象から外したタスクは、外したまま再発行する', async () => {
  s.tasks.push({ ...taskX(TaskStatus.FAILED), autoAssign: false, scheduledAt: null });
  await reissue();
  expect(s.tasks.find((t) => t.id !== 'X')).toMatchObject({ autoAssign: false, scheduledAt: null });
});

test.each([TaskStatus.PENDING, TaskStatus.ASSIGNED, TaskStatus.IN_PROGRESS, TaskStatus.COMPLETED])('DISPATCH-121 %s のタスクは再発行できない', async (state) => {
  s.tasks.push(taskX(state));
  const res = await reissue();
  expect(res.statusCode).toBe(409);
  expect(res.body).toEqual({ error: '失敗・取り消し済みのタスクだけ再発行できます' });
  expect(s.tasks).toHaveLength(1);
  expect(s.history).toEqual([]);
});

test('DISPATCH-122 存在しないタスクを再発行しようとすると、断る', async () => {
  const res = await reissue('nope');
  expect(res.statusCode).toBe(404);
  expect(res.body).toEqual({ error: 'タスクが見つかりません' });
  expect(s.tasks).toHaveLength(0);
});

test('DISPATCH-124 再発行したことのあるタスクを、もう一度再発行しようとすると、断る', async () => {
  s.tasks.push(taskX(TaskStatus.FAILED));
  s.tasks.push({ ...taskX(TaskStatus.PENDING), id: 'Y', reissuedFromTaskId: 'X' });
  const res = await reissue();
  expect(res.statusCode).toBe(409);
  expect(res.body).toEqual({ error: 'このタスクはもう再発行しました' });
  expect(s.tasks).toHaveLength(2);
  expect(s.history).toEqual([]);
});

test('DISPATCH-124 再発行したタスクが失敗したら、そのタスクからはもう一度再発行できる', async () => {
  s.tasks.push(taskX(TaskStatus.FAILED));
  s.tasks.push({ ...taskX(TaskStatus.FAILED), id: 'Y', reissuedFromTaskId: 'X' });
  const res = await reissue('Y');
  expect(res.statusCode).toBe(201);
  expect(s.tasks.find((t) => t.reissuedFromTaskId === 'Y')).toBeTruthy();
});
