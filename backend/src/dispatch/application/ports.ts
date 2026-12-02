// dispatch/application/ports.ts
// 運行管理の application が外を呼ぶ口（ポート）。実装は dispatch/outbound/、組み立ては main/dispatch.ts（docs/architecture.md の 11・12章）。
// application は Prisma・MQTT・Express・socket.io を import しない。ここに書く型も、DB や通信の形ではなく、運行管理の言葉で書く
//
// ロックを取る順番（11.1）：**いつも 車両 → タスク**。割り当ても取り消しも、この順番でロックする（デッドロックを避けるため）。
// 状態を書き換えるときは、**今の状態が from のときだけ**書き換える（changeStatusIf・assignIfPending）。書き換えなかったら false
import type { PlanTask, PlanVehicle, Point, TaskStatus, VehicleStatus } from '@ve-con/domain';
import type { UnitOfWork } from '../../shared/application/unitOfWork';

export type { Clock } from '../../shared/application/clock';
export type { Logger } from '../../shared/application/logger';

/** タスク1件（DB の tasks の1行と同じ項目） */
export interface TaskRecord {
  id: string;
  title: string;
  status: TaskStatus;
  priority: number;
  assignedVehicleId: string | null;
  startLocation: string | null;
  targetLocation: string | null;
  createdByUserId: string | null;
  scheduledAt: Date | null;
  autoAssign: boolean;
  startedAt: Date | null;
  completedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  reissuedFromTaskId: string | null;
}

/** 割り当ての判断に使う車両 */
export type VehicleRecord = PlanVehicle;

/** 自動割り当ての対象のタスク */
export interface AutoAssignTask extends PlanTask {
  title: string;
}

/** だれが割り当てたか */
export type AssignSource = 'manual' | 'auto';

/** 自動割り当てでその車両を選んだ根拠（履歴と記録に残す） */
export interface AssignBasis {
  startLocation: string | null;
  distanceM: number;
  batteryLevel: number;
}

/** タスクの履歴に残す出来事（今は outbound が今までと同じ文にして保存する。コードで保存する形への移行は別の PR。11.4） */
export type TaskHistoryEvent =
  | { kind: 'ASSIGNED'; source: AssignSource; vehicleId: string; basis: AssignBasis | null }
  | { kind: 'CANCELLED'; title: string; actorName: string } // 割り当て待ちを取り消した
  | { kind: 'ABORTED'; title: string; actorName: string }; // 割り当て済み・実行中を中止した

/** 車両の記録（DB の vehicle_logs。画面のお知らせにも出る）に残す出来事 */
export type VehicleLogEvent =
  | { kind: 'TASK_ASSIGNED'; title: string; source: AssignSource; basis: AssignBasis | null }
  | { kind: 'TASK_ABORTED'; title: string; actorName: string }
  | { kind: 'AUTO_ASSIGN_FAILED'; title: string };

// ---- UnitOfWork の中で使うリポジトリ（トランザクションの中で読み書き・ロックする）----

export interface TaskRepository {
  /** タスクの行をロックする（トランザクションが終わるまで、ほかの書き込みは待つ）。無ければ何もしない */
  lock(taskId: string): Promise<void>;
  findById(taskId: string): Promise<TaskRecord | null>;
  /** 割り当て待ちのときだけ、その車両に割り当てる（割り当て済みにする） */
  assignIfPending(taskId: string, vehicleId: string): Promise<boolean>;
  /** 今の状態が from のときだけ、to に移す。completedAt を渡したら終了日時も入れる */
  changeStatusIf(taskId: string, from: TaskStatus, to: TaskStatus, opts?: { completedAt?: Date }): Promise<boolean>;
  /** その車両が受け持っている（割り当て済み・実行中の）タスクの数。exceptTaskId は数えない */
  countActiveForVehicle(vehicleId: string, exceptTaskId?: string): Promise<number>;
}

export interface VehicleRepository {
  /** 車両の行をロックする。車両が無ければ false */
  lock(vehicleId: string): Promise<boolean>;
  findById(vehicleId: string): Promise<VehicleRecord | null>;
  /** 今の状態が from のときだけ、to に移す */
  changeStatusIf(vehicleId: string, from: VehicleStatus, to: VehicleStatus): Promise<boolean>;
}

export interface TaskHistoryRepository {
  add(taskId: string, status: TaskStatus, event: TaskHistoryEvent): Promise<void>;
}

export interface DispatchRepositories {
  tasks: TaskRepository;
  vehicles: VehicleRepository;
  histories: TaskHistoryRepository;
}

export type DispatchUnitOfWork = UnitOfWork<DispatchRepositories>;

// ---- トランザクションの外で読むもの ----

export interface DispatchReader {
  /** 取り消す前に、どの車両をロックするかを知るために読む（ロックはしない）。タスクが無ければ null */
  findTaskAssignee(taskId: string): Promise<{ assignedVehicleId: string | null } | null>;
  /** 自動割り当ての対象（割り当て待ちで、自動割り当ての対象から外していないもの） */
  pendingAutoAssignTasks(): Promise<AutoAssignTask[]>;
  /** 全車両（並びは DB から読んだ順。DISPATCH-003 の「車両の一覧で先に来た方」） */
  vehicles(): Promise<VehicleRecord[]>;
  /** 割り当て済み・実行中のタスクを持っている車両 */
  vehicleIdsWithActiveTasks(): Promise<string[]>;
}

/** 自動割り当てが使う設定（設定と承認のコンテキストが持つ値） */
export interface DispatchSettings {
  /** 設定「自動割り当て」が ON か（一度も保存していなければ OFF） */
  autoDispatchEnabled(): Promise<boolean>;
  /** 割り当てない電池残量（battMin）・バッテリー警告（battWarn）[%] */
  batteryThresholds(): Promise<{ battMin: number; battWarn: number }>;
  /** 全車両が使っている地図 */
  activeMapId(): Promise<string>;
}

/** ほかのコンテキストがメモリに持っている車両の状態（docs/architecture.md の 11.1 の表） */
export interface VehicleConditions {
  isManualDriving(vehicleId: string): boolean; // 遠隔操作
  hasLatchedEmergency(vehicleId: string): boolean; // 安全
  isMoving(vehicleId: string): boolean; // タスクでない移動（地点へ移動など）の途中か
}

/** 地点名 → 座標（地図のコンテキスト） */
export interface Waypoints {
  find(mapId: string, name: string | null): Point | null;
}

/** 車両への命令（MQTT の送信）。送るだけで、届いたかは待たない */
export interface VehicleCommands {
  /** 車両との通信網（MQTT のブローカー）につながっているか */
  isConnected(): boolean;
  assignTask(vehicleId: string, task: { taskId: string; title: string; startLocation: string | null; targetLocation: string | null }): void;
  cancelTask(vehicleId: string, taskId: string): void;
}

/** 車両の記録 */
export interface VehicleLog {
  record(vehicleId: string, event: VehicleLogEvent): Promise<void>;
}
