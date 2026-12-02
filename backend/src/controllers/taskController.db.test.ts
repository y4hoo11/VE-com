// controllers/taskController.db.test.ts（npm run test:db -w backend。本物の PostgreSQL を使う）
// 偽物の DB では確かめられないことを確かめる（spec/dispatch/cancel-task.feature）
//   - DISPATCH-036 閲覧者の取り消しを、実際のルート（ログインの確認と権限の確認）を通して断る
//   - DISPATCH-037・038 取り消しと割り当てが本当に同時に起きても、どちらかの順番の結果になる
//   - DISPATCH-045 取り消しと車両からの失敗の知らせが本当に同時に起きても、取り消しを上書きしない
//   - DISPATCH-123 閲覧者の再発行を、実際のルートを通して断る（spec/dispatch/reissue-task.feature）
// 車両への命令と画面への通知だけを偽物にする
import type { AddressInfo } from 'net';
import express from 'express';
import jwt from 'jsonwebtoken';
import type { Request, Response } from 'express';
import { afterAll, beforeEach, expect, test, vi } from 'vitest';
import { Role, TaskStatus, VehicleStatus } from '@prisma/client';

const sent = vi.hoisted(() => [] as { vehicleId: string; action: string; taskId: string }[]);

vi.mock('../services/mqttService', () => ({
  MAP_TOPIC: 'agv/config/map',
  MAP_SETTING_KEY: 'map.active',
  DEFAULT_MAP_ID: 'demo_map',
  isMapId: (v: string) => /^[A-Za-z0-9_-]{1,64}$/.test(v),
  mqttService: {
    sendVehicleCommand: (vehicleId: string, c: { action?: string; type?: string; taskId: string }) =>
      void sent.push({ vehicleId, action: c.action ?? c.type ?? '', taskId: c.taskId }),
    isConnected: () => true,
  },
}));
vi.mock('../services/socketService', () => ({
  socketService: { broadcastVehicleUpdate: () => {}, broadcastTasksChanged: () => {}, broadcastTaskProgress: () => {}, recordLog: async () => {} },
}));
vi.mock('../services/autoDispatchService', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  autoDispatchService: { noteFor: () => null, status: () => ({}), runNow: async () => 0 },
}));

import { prisma } from '../config/database';
import { deleteTask, reissueTask } from './taskController';
import { AssignConflictError, dispatchService } from '../services/dispatchService';
import { taskProgressService } from '../services/taskProgressService';
import routes from '../routes';

const OPERATOR = { id: 'u-op', username: 'オペ太郎', role: Role.OPERATOR };

async function cancel(taskId: string) {
  const res = { statusCode: 200, body: undefined as unknown, status(c: number) { this.statusCode = c; return this; }, json(b: unknown) { this.body = b; return this; } };
  const req = { params: { id: taskId }, body: {}, query: {}, user: OPERATOR };
  await deleteTask(req as unknown as Request, res as unknown as Response);
  return res as { statusCode: number; body: { error?: string } };
}

async function reset() {
  sent.length = 0;
  await prisma.taskHistory.deleteMany();
  await prisma.vehicleLog.deleteMany();
  await prisma.task.deleteMany();
  await prisma.vehicle.deleteMany();
  await prisma.user.deleteMany();
}

beforeEach(async () => {
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  await reset();
});

afterAll(async () => {
  await reset();
  await prisma.$disconnect();
});

test('DISPATCH-036 閲覧者は取り消せない（実際のルートを通す）', async () => {
  const viewer = await prisma.user.create({ data: { username: 'みる子', email: 'viewer@example.test', passwordHash: 'x', role: Role.VIEWER } });
  const operator = await prisma.user.create({ data: { username: 'オペ太郎', email: 'op@example.test', passwordHash: 'x', role: Role.OPERATOR } });
  await prisma.task.create({ data: { id: 'X', title: 'タスクX' } });
  const token = (u: { id: string; username: string; role: Role }) => jwt.sign({ sub: u.id, username: u.username, role: u.role }, process.env.JWT_SECRET!);

  const app = express();
  app.use(express.json());
  app.use('/api', routes);
  const server = app.listen(0);
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/tasks/X`;
  try {
    const denied = await fetch(url, { method: 'DELETE', headers: { Authorization: `Bearer ${token(viewer)}` } });
    expect(denied.status).toBe(403);
    expect(await denied.json()).toEqual({ error: 'この操作を行う権限がありません' });
    expect((await prisma.task.findUniqueOrThrow({ where: { id: 'X' } })).status).toBe(TaskStatus.PENDING);
    expect(await prisma.taskHistory.count()).toBe(0);

    // 同じルートで、オペレーターなら取り消せる（ルートがつながっていることの確かめ）
    const ok = await fetch(url, { method: 'DELETE', headers: { Authorization: `Bearer ${token(operator)}` } });
    expect(ok.status).toBe(200);
    expect((await prisma.task.findUniqueOrThrow({ where: { id: 'X' } })).status).toBe(TaskStatus.CANCELLED);
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test('DISPATCH-037・038 取り消しと自動割り当てが同時に起きても、どちらかの順番の結果になる', async () => {
  await prisma.vehicle.create({ data: { id: 'A', name: '車両A', status: VehicleStatus.IDLE, batteryLevel: 80 } });
  const seen = new Set<string>();
  for (let i = 0; i < 30; i++) {
    const taskId = `T${i}`;
    sent.length = 0;
    await prisma.vehicle.update({ where: { id: 'A' }, data: { status: VehicleStatus.IDLE } });
    await prisma.task.create({ data: { id: taskId, title: `タスク${i}` } });

    const [assigned, cancelled] = await Promise.allSettled([dispatchService.assignTask(taskId, 'A', { source: 'auto' }), cancel(taskId)]);

    // どちらの順番でも、取り消しは通り、タスクは取り消し済み・車両は待機中になる
    expect(cancelled.status).toBe('fulfilled');
    expect(cancelled.status === 'fulfilled' && cancelled.value.statusCode).toBe(200);
    expect((await prisma.task.findUniqueOrThrow({ where: { id: taskId } })).status).toBe(TaskStatus.CANCELLED);
    expect((await prisma.vehicle.findUniqueOrThrow({ where: { id: 'A' } })).status).toBe(VehicleStatus.IDLE);
    const actions = sent.filter((c) => c.taskId === taskId).map((c) => c.action);
    if (assigned.status === 'fulfilled') {
      // DISPATCH-038 割り当てが先：割り当ての命令のあとに中止の命令
      expect(actions).toEqual(['TASK_ASSIGN', 'CANCEL_TASK']);
      seen.add('038');
    } else {
      // DISPATCH-037 取り消しが先：割り当ては通らず、車両には何も送らない
      expect(assigned.reason).toBeInstanceOf(AssignConflictError);
      expect(actions).toEqual([]);
      seen.add('037');
    }
  }
  console.info(`[DISPATCH-037・038] 起きた順番: ${[...seen].join('・')}`);
});

test('DISPATCH-045 取り消しと車両からの失敗の知らせが同時に起きても、取り消しを上書きしない', async () => {
  await prisma.vehicle.create({ data: { id: 'A', name: '車両A', status: VehicleStatus.RUNNING, batteryLevel: 80 } });
  for (let i = 0; i < 30; i++) {
    const taskId = `P${i}`;
    await prisma.task.create({ data: { id: taskId, title: `タスク${i}`, status: TaskStatus.IN_PROGRESS, assignedVehicleId: 'A', startedAt: new Date() } });

    const [, res] = await Promise.all([taskProgressService.handle('A', { taskId, status: TaskStatus.FAILED }), cancel(taskId)]);

    const after = await prisma.task.findUniqueOrThrow({ where: { id: taskId }, include: { histories: true } });
    const statuses = after.histories.map((h) => h.status);
    if (res.statusCode === 200) {
      // 取り消しが通ったら、あとから書かれた失敗で上書きされない
      expect(after.status).toBe(TaskStatus.CANCELLED);
      expect(statuses).not.toContain(TaskStatus.FAILED);
    } else {
      // 失敗の知らせが先に書かれたら、取り消しは断られる（DISPATCH-032）
      expect(res.statusCode).toBe(409);
      expect(after.status).toBe(TaskStatus.FAILED);
      expect(statuses).not.toContain(TaskStatus.CANCELLED);
    }
    // タスクは片方の結果だけを持つ
    expect(statuses).toHaveLength(1);
  }
});

test('DISPATCH-123 閲覧者は再発行できない（実際のルートを通す）', async () => {
  const viewer = await prisma.user.create({ data: { username: 'みる子', email: 'viewer@example.test', passwordHash: 'x', role: Role.VIEWER } });
  const operator = await prisma.user.create({ data: { username: 'オペ太郎', email: 'op@example.test', passwordHash: 'x', role: Role.OPERATOR } });
  await prisma.task.create({ data: { id: 'X', title: '部品運搬', status: TaskStatus.FAILED } });
  const token = (u: { id: string; username: string; role: Role }) => jwt.sign({ sub: u.id, username: u.username, role: u.role }, process.env.JWT_SECRET!);

  const app = express();
  app.use(express.json());
  app.use('/api', routes);
  const server = app.listen(0);
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/tasks/X/reissue`;
  try {
    const denied = await fetch(url, { method: 'POST', headers: { Authorization: `Bearer ${token(viewer)}` } });
    expect(denied.status).toBe(403);
    expect(await denied.json()).toEqual({ error: 'この操作を行う権限がありません' });
    expect(await prisma.task.count()).toBe(1);

    // 同じルートで、オペレーターなら再発行できる（ルートがつながっていることの確かめ）
    const ok = await fetch(url, { method: 'POST', headers: { Authorization: `Bearer ${token(operator)}` } });
    expect(ok.status).toBe(201);
    const created = await prisma.task.findFirstOrThrow({ where: { id: { not: 'X' } } });
    expect(created).toMatchObject({ title: '部品運搬', status: TaskStatus.PENDING, createdByUserId: operator.id });
    expect((await prisma.task.findUniqueOrThrow({ where: { id: 'X' } })).status).toBe(TaskStatus.FAILED);
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test('DISPATCH-125 2人がほぼ同時に同じタスクを再発行しても、新しいタスクは1つだけできる', async () => {
  const reissueAs = async (taskId: string, user: { id: string; username: string; role: Role }) => {
    const res = { statusCode: 200, body: undefined as unknown, status(c: number) { this.statusCode = c; return this; }, json(b: unknown) { this.body = b; return this; } };
    await reissueTask({ params: { id: taskId }, body: {}, query: {}, user } as unknown as Request, res as unknown as Response);
    return res as { statusCode: number; body: { error?: string } };
  };
  const a = await prisma.user.create({ data: { username: 'オペ太郎', email: 'a@example.test', passwordHash: 'x', role: Role.OPERATOR } });
  const b = await prisma.user.create({ data: { username: 'オペ花子', email: 'b@example.test', passwordHash: 'x', role: Role.OPERATOR } });
  for (let i = 0; i < 20; i++) {
    const id = `R${i}`;
    await prisma.task.create({ data: { id, title: `タスク${i}`, status: TaskStatus.FAILED } });
    const results = await Promise.all([reissueAs(id, a), reissueAs(id, b)]);
    expect(results.map((r) => r.statusCode).sort()).toEqual([201, 409]);
    expect(results.find((r) => r.statusCode === 409)!.body).toEqual({ error: 'このタスクはもう再発行しました' });
    expect(await prisma.task.count({ where: { reissuedFromTaskId: id } })).toBe(1);
  }
});
