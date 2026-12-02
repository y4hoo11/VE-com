// dispatch/application/fakes.testing.ts
// application の単体テスト（*.test.ts）で使う、ポートの偽物。メモリの上でタスクと車両を持つ。
// UnitOfWork はロックの順番を記録するだけ（本物のロックとトランザクションは、シナリオのテストで確かめる）。
// 本番のビルドには入れない（tsconfig.json の exclude）
import type { TaskStatus, VehicleStatus } from '@ve-con/domain';
import type { DispatchEvent } from './events';
import type {
  DispatchReader,
  DispatchRepositories,
  DispatchSettings,
  DispatchUnitOfWork,
  TaskHistoryEvent,
  TaskRecord,
  VehicleCommands,
  VehicleConditions,
  VehicleLog,
  VehicleLogEvent,
  VehicleRecord,
  Waypoints,
} from './ports';

export const NOW = new Date('2026-12-02T10:00:00Z');

export const taskRecord = (over: Partial<TaskRecord> & { id: string }): TaskRecord => ({
  title: `タスク${over.id}`,
  status: 'PENDING',
  priority: 3,
  assignedVehicleId: null,
  startLocation: 'Dock-A',
  targetLocation: 'Dock-B',
  createdByUserId: null,
  scheduledAt: null,
  autoAssign: true,
  startedAt: null,
  completedAt: null,
  createdAt: new Date(NOW.getTime() - 60_000),
  updatedAt: new Date(NOW.getTime() - 60_000),
  reissuedFromTaskId: null,
  ...over,
});

export const vehicleRecord = (over: Partial<VehicleRecord> & { id: string }): VehicleRecord => ({
  status: 'IDLE',
  batteryLevel: 80,
  currentX: 0,
  currentY: 0,
  currentMapId: 'demo_map',
  lastHeartbeat: new Date(NOW.getTime() - 500),
  ...over,
});

export class FakeWorld {
  tasks = new Map<string, TaskRecord>();
  vehicles = new Map<string, VehicleRecord>();
  histories: { taskId: string; status: TaskStatus; event: TaskHistoryEvent }[] = [];
  logs: { vehicleId: string; event: VehicleLogEvent }[] = [];
  commands: { vehicleId: string; command: string; taskId: string }[] = [];
  locks: string[] = []; // ロックした順（'vehicle:A'・'task:X'）
  connected = true;
  autoEnabled = true;
  /** トランザクションの中で、最初に何かを読む前に呼ぶ（同時に起きた操作を差し込む） */
  beforeTx: (() => void) | null = null;
  /** 書き込みを失敗させる */
  failWrites = false;

  add(...items: (TaskRecord | VehicleRecord)[]) {
    for (const i of items) {
      if ('title' in i) this.tasks.set(i.id, i);
      else this.vehicles.set(i.id, i);
    }
    return this;
  }

  private activeCount(vehicleId: string, except?: string) {
    return [...this.tasks.values()].filter((t) => t.assignedVehicleId === vehicleId && t.id !== except && (t.status === 'ASSIGNED' || t.status === 'IN_PROGRESS')).length;
  }

  private repos(): DispatchRepositories {
    const write = () => {
      if (this.failWrites) throw new Error('書き込みの失敗');
    };
    return {
      tasks: {
        lock: async (id) => void this.locks.push(`task:${id}`),
        findById: async (id) => (this.tasks.has(id) ? { ...this.tasks.get(id)! } : null),
        assignIfPending: async (id, vehicleId) => {
          const t = this.tasks.get(id);
          if (!t || t.status !== 'PENDING') return false;
          write();
          this.tasks.set(id, { ...t, status: 'ASSIGNED', assignedVehicleId: vehicleId });
          return true;
        },
        changeStatusIf: async (id, from, to, opts) => {
          const t = this.tasks.get(id);
          if (!t || t.status !== from) return false;
          write();
          this.tasks.set(id, { ...t, status: to, ...(opts?.completedAt ? { completedAt: opts.completedAt } : {}) });
          return true;
        },
        countActiveForVehicle: async (vehicleId, except) => this.activeCount(vehicleId, except),
      },
      vehicles: {
        lock: async (id) => {
          this.locks.push(`vehicle:${id}`);
          return this.vehicles.has(id);
        },
        findById: async (id) => (this.vehicles.has(id) ? { ...this.vehicles.get(id)! } : null),
        changeStatusIf: async (id, from: VehicleStatus, to: VehicleStatus) => {
          const v = this.vehicles.get(id);
          if (!v || v.status !== from) return false;
          this.vehicles.set(id, { ...v, status: to });
          return true;
        },
      },
      histories: {
        add: async (taskId, status, event) => void this.histories.push({ taskId, status, event }),
      },
    };
  }

  // 書き込みはトランザクションが終わるまで本物に反映しない（例外なら捨てる）
  uow: DispatchUnitOfWork = {
    run: async (work) => {
      const saved = { tasks: new Map(this.tasks), vehicles: new Map(this.vehicles), histories: [...this.histories] };
      const hook = this.beforeTx;
      this.beforeTx = null;
      hook?.();
      try {
        return await work(this.repos());
      } catch (e) {
        this.tasks = saved.tasks;
        this.vehicles = saved.vehicles;
        this.histories = saved.histories;
        throw e;
      }
    },
  };

  reader: DispatchReader = {
    findTaskAssignee: async (id) => (this.tasks.has(id) ? { assignedVehicleId: this.tasks.get(id)!.assignedVehicleId } : null),
    pendingAutoAssignTasks: async () => [...this.tasks.values()].filter((t) => t.status === 'PENDING' && t.autoAssign),
    vehicles: async () => [...this.vehicles.values()],
    vehicleIdsWithActiveTasks: async () => [...this.vehicles.keys()].filter((id) => this.activeCount(id) > 0),
  };

  settings: DispatchSettings = {
    autoDispatchEnabled: async () => this.autoEnabled,
    batteryThresholds: async () => ({ battMin: 20, battWarn: 30 }),
    activeMapId: async () => 'demo_map',
  };

  conditions: VehicleConditions = { isManualDriving: () => false, hasLatchedEmergency: () => false, isMoving: () => false };

  waypoints: Waypoints = {
    find: (_map, name) => ({ 'Dock-A': { x: 0, y: 0 }, 'Dock-B': { x: 10, y: 0 } } as Record<string, { x: number; y: number }>)[name ?? ''] ?? null,
  };

  vehicleCommands: VehicleCommands = {
    isConnected: () => this.connected,
    assignTask: (vehicleId, t) => void this.commands.push({ vehicleId, command: 'TASK_ASSIGN', taskId: t.taskId }),
    cancelTask: (vehicleId, taskId) => void this.commands.push({ vehicleId, command: 'CANCEL_TASK', taskId }),
  };

  vehicleLog: VehicleLog = { record: async (vehicleId, event) => void this.logs.push({ vehicleId, event }) };

  clock = { now: () => NOW };
  logger = { info: () => {}, error: () => {} };
}

export const eventTypes = (events: DispatchEvent[]) => events.map((e) => e.type);
