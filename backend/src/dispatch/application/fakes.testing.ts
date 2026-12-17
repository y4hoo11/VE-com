// dispatch/application/fakes.testing.ts
// application の単体テスト（*.test.ts）で使う、ポートの偽物。メモリの上でタスクと車両を持つ。
// UnitOfWork はロックの順番を記録するだけ（本物のロックとトランザクションは、シナリオのテストで確かめる）。
// 本番のビルドには入れない（tsconfig.json の exclude）
import type { OperatingHours, TaskStatus, VehicleStatus } from '@ve-con/domain';
import type { LogEntry } from '../../shared/application/logger';
import type { DispatchEvent } from './events';
import { AlreadyReissuedError } from './ports';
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
  /** beforeTx と同じだが、毎回呼ぶ */
  everyTx: (() => void) | null = null;
  users = new Set<string>();
  private seq = 0;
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

  private findReissue(sourceId: string) {
    return [...this.tasks.values()].find((t) => t.reissuedFromTaskId === sourceId) ?? null;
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
        create: async (t) => {
          write();
          if (t.reissuedFromTaskId && this.findReissue(t.reissuedFromTaskId)) throw new AlreadyReissuedError(t.reissuedFromTaskId);
          const created = taskRecord({ ...t, id: `new-${++this.seq}`, reissuedFromTaskId: t.reissuedFromTaskId ?? null, createdAt: NOW, updatedAt: NOW });
          this.tasks.set(created.id, created);
          return { ...created };
        },
        updateIf: async (id, from, change) => {
          const t = this.tasks.get(id);
          if (!t || t.status !== from) return null;
          write();
          const next = { ...t, ...change };
          this.tasks.set(id, next);
          return { ...next };
        },
        reportProgressIfUnfinished: async (id, vehicleId, change) => {
          const t = this.tasks.get(id);
          if (!t || t.assignedVehicleId !== vehicleId || ['COMPLETED', 'FAILED', 'CANCELLED'].includes(t.status)) return false;
          write();
          this.tasks.set(id, { ...t, ...change });
          return true;
        },
        revertToPendingIf: async (id, vehicleId) => {
          const t = this.tasks.get(id);
          if (!t || t.status !== 'ASSIGNED' || t.assignedVehicleId !== vehicleId) return false;
          write();
          this.tasks.set(id, { ...t, status: 'PENDING', assignedVehicleId: null });
          return true;
        },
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
      this.everyTx?.();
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
    findTask: async (id) => (this.tasks.has(id) ? { ...this.tasks.get(id)! } : null),
    findVehicle: async (id) => (this.vehicles.has(id) ? { ...this.vehicles.get(id)! } : null),
    countActiveForVehicle: async (id) => this.activeCount(id),
    userExists: async (id) => this.users.has(id),
    assignedTasks: async () =>
      [...this.tasks.values()]
        .filter((t) => t.status === 'ASSIGNED' && t.assignedVehicleId)
        .map((t) => ({ id: t.id, title: t.title, assignedVehicleId: t.assignedVehicleId!, assignedAt: null })),
    isReissued: async (id) => this.findReissue(id) !== null,
    listTasks: async () => [],
    taskDetail: async () => null,
  };

  settings: DispatchSettings = {
    autoDispatchEnabled: async () => this.autoEnabled,
    batteryThresholds: async () => ({ battMin: 20, battWarn: 30 }),
    activeMapId: async () => 'demo_map',
    operatingHours: async () => this.operatingHours,
  };
  /** 設定「稼働時間帯」（既定は終日） */
  operatingHours: OperatingHours = { allDay: true };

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
  errors: string[] = [];
  /** 書いた error の記録の種類（event） */
  logger = { info: () => {}, warn: () => {}, error: (e: LogEntry) => void this.errors.push(e.event) };
}

export const eventTypes = (events: DispatchEvent[]) => events.map((e) => e.type);
