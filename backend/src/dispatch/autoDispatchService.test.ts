// dispatch/autoDispatchService.test.ts（npm test -w backend）
// DISPATCH-020（3秒ごとの見回り）だけを、DB・通信・設定を偽物に差し替え、偽の時計で確かめる。
// 時間が過ぎることが条件のシナリオなので、本物の時計で外から確かめるシナリオのテスト（backend/test/scenarios）には、まだ書けない。
// 層に分けるときに application へ時計のポートを入れたら、シナリオのテストに移してこのファイルを消す（docs/architecture.md の 16.1 の「時計」）。
// ほかの自動割り当てのシナリオは backend/test/scenarios/dispatch/auto-assign.test.ts
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { TaskStatus, VehicleStatus } from '@prisma/client';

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
  return { svc: auto.autoDispatchService, assignTask: vi.mocked(dispatch.dispatchService.assignTask) };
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
