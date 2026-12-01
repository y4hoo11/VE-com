// dispatch/taskProgressService.test.ts（npm test -w backend）
// 車両から届くタスクの進捗を、DB・通信を偽物に差し替えて確かめる（spec/dispatch/cancel-task.feature の DISPATCH-075）。
// 取り消しとほぼ同時に届いたとき（DISPATCH-045）は、書き込みの条件（終わっていないときだけ書く）で確かめる。本当に同時に起きたときは taskController.db.test.ts
import { beforeEach, expect, test, vi } from 'vitest';
import { TaskStatus } from '@prisma/client';

const s = vi.hoisted(() => ({
  task: null as null | { id: string; title: string; status: string; assignedVehicleId: string; startedAt: Date | null },
  onBeforeWrite: null as null | (() => void),
}));

vi.mock('../shared/config/database', () => ({
  prisma: {
    task: {
      findUnique: vi.fn(async () => (s.task ? { ...s.task } : null)),
      // 本物の DB と同じく、where の status の条件に合うときだけ書く
      updateMany: vi.fn(async ({ where, data }: { where: { status: { notIn: string[] } }; data: { status: string } }) => {
        s.onBeforeWrite?.();
        if (!s.task || where.status.notIn.includes(s.task.status)) return { count: 0 };
        s.task.status = data.status;
        return { count: 1 };
      }),
    },
    taskHistory: { create: vi.fn() },
  },
}));
vi.mock('../shared/socketService', () => ({
  socketService: { broadcastTaskProgress: vi.fn(), recordLog: vi.fn(async () => {}), broadcastTasksChanged: vi.fn() },
}));
vi.mock('./dispatchTrigger', () => ({ requestDispatch: vi.fn() }));

import { taskProgressService } from './taskProgressService';
import { prisma } from '../shared/config/database';
import { socketService } from '../shared/socketService';

beforeEach(() => {
  vi.clearAllMocks();
  s.task = null;
  s.onBeforeWrite = null;
});

// 取り消し済みのタスクに届いた知らせの扱いは、PR #63 で決める（DISPATCH-045 だけここで確かめる）
const finished = [TaskStatus.COMPLETED, TaskStatus.FAILED];
const progress = [TaskStatus.IN_PROGRESS, TaskStatus.COMPLETED, TaskStatus.FAILED, TaskStatus.CANCELLED];
const cases = finished.flatMap((state) => progress.map((p) => [state, p] as const));

test.each(cases)('DISPATCH-075 %s のタスクに車両から %s の進捗が届いても、無視する', async (state, p) => {
  s.task = { id: 'X', title: 'タスクX', status: state, assignedVehicleId: 'A', startedAt: null };
  await taskProgressService.handle('A', { taskId: 'X', status: p, phase: 'TO_TARGET', progress: 50 });
  expect(prisma.task.updateMany).not.toHaveBeenCalled();
  expect(prisma.taskHistory.create).not.toHaveBeenCalled();
  expect(socketService.recordLog).not.toHaveBeenCalled();
});

test('DISPATCH-045 取り消しとほぼ同時に車両から失敗の知らせが届いても、取り消しを上書きしない', async () => {
  s.task = { id: 'X', title: 'タスクX', status: TaskStatus.IN_PROGRESS, assignedVehicleId: 'A', startedAt: new Date() };
  // 失敗の知らせを読み込んだあと、書き込む前にオペレーターが取り消す
  s.onBeforeWrite = () => void (s.task!.status = TaskStatus.CANCELLED);
  await taskProgressService.handle('A', { taskId: 'X', status: TaskStatus.FAILED });
  expect(s.task.status).toBe(TaskStatus.CANCELLED);
  expect(prisma.taskHistory.create).not.toHaveBeenCalled();
  expect(socketService.recordLog).not.toHaveBeenCalled();
});

test('DISPATCH-070 取り消されていなければ、届いた進捗を書き込む', async () => {
  s.task = { id: 'Y', title: 'タスクY', status: TaskStatus.ASSIGNED, assignedVehicleId: 'A', startedAt: null };
  await taskProgressService.handle('A', { taskId: 'Y', status: TaskStatus.IN_PROGRESS, phase: 'TO_START' });
  expect(s.task.status).toBe(TaskStatus.IN_PROGRESS);
  expect(prisma.taskHistory.create).toHaveBeenCalledTimes(1);
});
