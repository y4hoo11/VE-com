// dispatch/autoDispatchService.test.ts（npm test -w backend）
// 自動割り当ての「いつ・どう動くか」を、DB・通信・設定を偽物に差し替えて確かめる。
// 決め方そのもの（だれに割り当てるか）は autoDispatchPlan.test.ts、書き込みの確かめ直しは dispatchService.test.ts
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { LogLevel, TaskStatus, VehicleStatus } from '@prisma/client';

type FakeTask = { id: string; title: string; status: TaskStatus; autoAssign: boolean; priority: number; startLocation: string; targetLocation: string; scheduledAt: Date | null; createdAt: Date };
type FakeVehicle = { id: string; status: VehicleStatus; batteryLevel: number; currentX: number; currentY: number; currentMapId: string | null };

const s = vi.hoisted(() => ({
  settings: new Map<string, string>(),
  tasks: [] as FakeTask[],
  vehicles: [] as FakeVehicle[],
  busy: [] as string[],
  connected: true,
  taskWheres: [] as unknown[],
}));

vi.mock('../shared/config/database', () => ({
  prisma: {
    systemSetting: { findUnique: async ({ where }: { where: { key: string } }) => (s.settings.has(where.key) ? { key: where.key, value: s.settings.get(where.key) } : null) },
    task: {
      findMany: async ({ where }: { where: { status: unknown; autoAssign?: boolean } }) => {
        s.taskWheres.push(where);
        if (where.status === 'PENDING') return s.tasks.filter((t) => t.status === 'PENDING' && (where.autoAssign === undefined || t.autoAssign === where.autoAssign));
        return s.busy.map((id) => ({ assignedVehicleId: id }));
      },
    },
    // 最後の定期報告は「今」とする（見回りのときの時刻で作る）
    vehicle: { findMany: async () => s.vehicles.map((v) => ({ ...v, lastHeartbeat: new Date() })) },
  },
}));
vi.mock('../settings/settingsController', () => ({ loadOpsSettings: async () => ({ battMin: 20, battWarn: 30 }) }));
vi.mock('../shared/mqttService', () => ({
  DEFAULT_MAP_ID: 'demo_map',
  MAP_SETTING_KEY: 'map.active',
  mqttService: { isConnected: () => s.connected, hasPendingMove: () => null },
}));
vi.mock('../shared/socketService', () => ({ socketService: { broadcastTasksChanged: vi.fn(), recordLog: vi.fn(async () => {}) } }));
vi.mock('../map/waypointService', () => ({
  waypointService: { find: (_map: string, name: string | null) => ({ 'Dock-A': { x: 0, y: 0 }, 'Dock-B': { x: 10, y: 0 } } as Record<string, { x: number; y: number }>)[name ?? ''] ?? null },
}));
vi.mock('../remote-operation/manualDriveService', () => ({ manualDriveService: { isDriving: () => false } }));
vi.mock('../safety/emergencyState', () => ({ emergencyState: { hasLatched: () => false } }));
vi.mock('./dispatchTrigger', () => ({ onDispatchRequest: () => {} }));
vi.mock('./dispatchService', () => {
  class AssignConflictError extends Error {}
  return { AssignConflictError, dispatchService: { assignTask: vi.fn(async () => ({})) } };
});

const load = async () => {
  const auto = await import('./autoDispatchService');
  const dispatch = await import('./dispatchService');
  const socket = await import('../shared/socketService');
  return { svc: auto.autoDispatchService, assignTask: vi.mocked(dispatch.dispatchService.assignTask), AssignConflictError: dispatch.AssignConflictError, recordLog: vi.mocked(socket.socketService.recordLog) };
};

let seq = 0;
const task = (over: Partial<FakeTask> = {}): FakeTask => ({
  id: `T${++seq}`, title: `タスク${seq}`, status: TaskStatus.PENDING, autoAssign: true, priority: 3,
  startLocation: 'Dock-A', targetLocation: 'Dock-B', scheduledAt: null, createdAt: new Date(Date.now() - 60_000), ...over,
});
const vehicle = (id: string, over: Partial<FakeVehicle> = {}): FakeVehicle => ({
  id, status: VehicleStatus.IDLE, batteryLevel: 80, currentX: 5, currentY: 0, currentMapId: 'demo_map', ...over,
});

beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  s.settings = new Map([['dispatch.auto_enabled', 'ON']]);
  s.tasks = [];
  s.vehicles = [];
  s.busy = [];
  s.connected = true;
  s.taskWheres = [];
});
afterEach(() => {
  vi.useRealTimers();
});

test('DISPATCH-001 割り当てるときは、出発地までの距離と電池を理由に添えて、自動割り当てとして書き込む', async () => {
  const { svc, assignTask } = await load();
  const t = task();
  s.tasks = [t];
  s.vehicles = [vehicle('B', { currentX: 5, batteryLevel: 80 })];
  expect(await svc.runNow()).toBe(1);
  expect(assignTask).toHaveBeenCalledWith(t.id, 'B', expect.objectContaining({ source: 'auto', reason: 'Dock-A まで約 5.0 m、電池 80%' }));
});

test('DISPATCH-013 設定「自動割り当て」が OFF なら割り当てない', async () => {
  const { svc, assignTask } = await load();
  s.settings.set('dispatch.auto_enabled', 'OFF');
  s.tasks = [task()];
  s.vehicles = [vehicle('A')];
  expect(await svc.runNow()).toBe(0);
  expect(assignTask).not.toHaveBeenCalled();
  expect(svc.status().waiting).toEqual({}); // 待ちの理由は出ない
});

test('DISPATCH-014 設定「自動割り当て」を一度も保存していなければ、割り当てない', async () => {
  const { svc, assignTask } = await load();
  s.settings = new Map(); // 一度も保存していない
  s.tasks = [task()];
  s.vehicles = [vehicle('A')];
  expect(await svc.runNow()).toBe(0);
  expect(assignTask).not.toHaveBeenCalled();
  expect(svc.status().enabled).toBe(false);
});

test('DISPATCH-015 自動割り当ての対象から外したタスクは割り当てない', async () => {
  const { svc, assignTask } = await load();
  s.tasks = [task({ autoAssign: false })];
  s.vehicles = [vehicle('A')];
  expect(await svc.runNow()).toBe(0);
  expect(assignTask).not.toHaveBeenCalled();
  expect(s.taskWheres[0]).toMatchObject({ status: 'PENDING', autoAssign: true });
  expect(svc.status().waiting).toEqual({}); // 待ちの理由は出ない
});

test('DISPATCH-020 きっかけが何も起きなくても、3秒ごとの見回りで割り当てる', async () => {
  vi.useFakeTimers();
  const { svc, assignTask } = await load();
  s.tasks = [task()];
  s.vehicles = [vehicle('A', { status: VehicleStatus.RUNNING })]; // 空いている車両はいない
  svc.start();
  await vi.advanceTimersByTimeAsync(0);
  expect(assignTask).not.toHaveBeenCalled();

  s.vehicles = [vehicle('A')]; // 車両Aが空く（ほかのきっかけは起こさない）
  await vi.advanceTimersByTimeAsync(2999);
  expect(assignTask).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(assignTask).toHaveBeenCalledTimes(1);
});

test('DISPATCH-023 割り当てる直前に車両の状態が変わっていたら、割り当てず「割り当てを決め直しています」で待たせ、すぐ決め直す', async () => {
  const { svc, assignTask, AssignConflictError, recordLog } = await load();
  const t = task();
  s.tasks = [t];
  s.vehicles = [vehicle('A')];
  assignTask.mockRejectedValueOnce(new AssignConflictError('この車両は異常停止中のため割り当てられません'));
  expect(await svc.runNow()).toBe(0);
  expect(svc.noteFor(t.id)).toBe('割り当てを決め直しています');
  expect(recordLog).not.toHaveBeenCalled(); // 失敗としては記録しない
  await vi.waitFor(() => expect(assignTask).toHaveBeenCalledTimes(2)); // 次の見回りを待たずに決め直す
});

test('DISPATCH-024 自動割り当てが書き込む前にタスクが取り消されたら、割り当てず、見回りを待たずにすぐ決め直す', async () => {
  const { svc, assignTask, AssignConflictError, recordLog } = await load();
  const t = task();
  s.tasks = [t];
  s.vehicles = [vehicle('A')];
  // 書き込む時点で、タスクはもう割り当て待ちではない（取り消された）
  assignTask.mockRejectedValueOnce(new AssignConflictError('このタスクは割り当て待ちではありません'));
  expect(await svc.runNow()).toBe(0);
  expect(recordLog).not.toHaveBeenCalled();
  s.tasks = []; // 取り消し済みなので、次の回には割り当て待ちとして出てこない
  await vi.waitFor(() => expect(s.taskWheres.length).toBe(2)); // 次の回で決め直す
  expect(assignTask).toHaveBeenCalledTimes(1);
});

test('DISPATCH-026 割り当てに失敗したら、エラーとして記録して待たせる', async () => {
  const { svc, assignTask, recordLog } = await load();
  const t = task({ title: 'タスクX' });
  s.tasks = [t];
  s.vehicles = [vehicle('A')];
  vi.spyOn(console, 'error').mockImplementation(() => {});
  assignTask.mockRejectedValueOnce(new Error('DB に書き込めない'));
  expect(await svc.runNow()).toBe(0);
  expect(svc.noteFor(t.id)).toBe('割り当てに失敗しました（サーバーのログを確認してください）');
  expect(recordLog).toHaveBeenCalledWith('A', LogLevel.ERROR, 'タスク [タスクX] の自動割り当てに失敗しました');
});
