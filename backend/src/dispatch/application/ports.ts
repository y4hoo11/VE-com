// dispatch/application/ports.ts
// 運行管理の application が外を呼ぶ口（ポート）。実装は dispatch/outbound/、組み立ては main/dispatch.ts（docs/architecture.md の 11・12章）。
// application は Prisma・MQTT・Express・socket.io を import しない。ここに書く型も、DB や通信の形ではなく、運行管理の言葉で書く
//
// ロックを取る順番（11.1）：**いつも 車両 → タスク**。割り当て・取り消し・状態の手動の変更は、この順番でロックする（デッドロックを避けるため）。
// 状態を書き換えるときは、**今の状態が from のときだけ**書き換える（changeStatusIf・assignIfPending・updateIf）。書き換えなかったら false（null）。
// 車両からの進捗はロックしない。「終わっていないときだけ」書く（reportProgressIfUnfinished）
import type { OperatingHours, PlanTask, PlanVehicle, Point, TaskPhase, TaskStatus, VehicleStatus } from '@ve-con/domain';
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

/** 新しく作るタスク */
export interface NewTask {
  title: string;
  status: TaskStatus;
  startLocation: string | null;
  targetLocation: string | null;
  priority: number;
  scheduledAt: Date | null;
  autoAssign: boolean;
  createdByUserId: string | null;
  /** 再発行で作るときの元のタスク。同じタスクからは1つしか作れない（作れなければ AlreadyReissuedError） */
  reissuedFromTaskId?: string;
}

/** タスクの内容（編集できる項目） */
export interface TaskContent {
  title?: string;
  priority?: number;
  startLocation?: string | null;
  targetLocation?: string | null;
  scheduledAt?: Date | null;
  autoAssign?: boolean;
}

/** タスクの書き換え（内容と状態と日時） */
export interface TaskChange extends TaskContent {
  status?: TaskStatus;
  startedAt?: Date;
  completedAt?: Date;
}

/** 同じタスクからもう再発行していた（同時に再発行して、先を越された）。出口が投げ、ユースケースが受け止める */
export class AlreadyReissuedError extends Error {
  constructor(sourceTaskId: string) {
    super(`タスク ${sourceTaskId} はもう再発行されています`);
    this.name = 'AlreadyReissuedError';
  }
}

/** 一覧・1件で返すタスク（作成者を付ける。担当の車両は assignedVehicleId だけ） */
export interface TaskView extends TaskRecord {
  createdByUser: { id: string; username: string; email: string } | null;
}

/** タスクの履歴1件（id は文字列にしたもの） */
export interface TaskHistoryRecord {
  id: string;
  taskId: string;
  status: TaskStatus;
  note: string | null;
  timestamp: Date;
}

/** 1件で返すタスク（履歴は古い順） */
export interface TaskDetail extends TaskView {
  histories: TaskHistoryRecord[];
}

/** タスク一覧の絞り込みと並び */
export interface TaskListQuery {
  /** この状態のものだけ（無ければ全部） */
  statuses?: readonly TaskStatus[];
  /** この状態のものを除く */
  excludeStatus?: TaskStatus;
  /** newest … 作った日時の新しい順。recentlyFinished … 終わった日時の新しい順（無いものは後）→ 更新の新しい順 */
  order: 'newest' | 'recentlyFinished';
  limit?: number;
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
  | { kind: 'ABORTED'; title: string; actorName: string } // 割り当て済み・実行中を中止した
  | { kind: 'CREATED'; actorName: string } // 作った（DISPATCH-130）
  | { kind: 'REISSUED'; sourceTitle: string; actorName: string }
  | { kind: 'STATUS_CHANGED'; from: TaskStatus; to: TaskStatus; actorName: string } // 手で状態を変えた（DISPATCH-101）
  | { kind: 'EDITED'; fields: (keyof TaskContent)[]; actorName: string } // 内容を編集した（fields … 変えた項目。並びは履歴に残す順。DISPATCH-110）
  | { kind: 'PROGRESS'; phase: TaskPhase | null; message: string } // 車両から進捗が届いた
  | { kind: 'ACK_TIMEOUT'; vehicleId: string } // 車両の受け取りが確かめられず、割り当て待ちに戻した（DISPATCH-027）
  | { kind: 'COMPLETED_AFTER_CANCEL'; vehicleId: string }; // 取り消したあとに、車両から完了の知らせが届いた（DISPATCH-043）

/** 車両の記録（DB の vehicle_logs。画面のお知らせにも出る）に残す出来事 */
export type VehicleLogEvent =
  | { kind: 'TASK_ASSIGNED'; title: string; source: AssignSource; basis: AssignBasis | null }
  | { kind: 'TASK_ABORTED'; title: string; actorName: string }
  | { kind: 'AUTO_ASSIGN_FAILED'; title: string }
  | { kind: 'TASK_PROGRESS'; title: string; status: TaskStatus; phase: TaskPhase | null; message: string }
  /** タスクでない移動（地点へ移動・ホームへ戻る）が終わった */
  | { kind: 'MOVE_FINISHED'; command: 'GOTO' | 'RETURN_HOME'; goal: string; result: 'COMPLETED' | 'FAILED'; message: string }
  /** 割り当てたタスクを、車両が受け取った（最初の実行中の知らせ。DISPATCH-025） */
  | { kind: 'TASK_ACKNOWLEDGED'; title: string }
  /** 車両の受け取りが確かめられず、割り当て待ちに戻した（DISPATCH-027） */
  | { kind: 'TASK_ACK_TIMEOUT'; title: string }
  /** 割り当て待ちに戻したタスクを、その車両がまだ進めている（DISPATCH-028） */
  | { kind: 'TASK_PROGRESS_AFTER_RETURN'; title: string }
  /** 中止の命令を、車両が受け取った（中止の知らせ。DISPATCH-039） */
  | { kind: 'TASK_ABORT_ACKNOWLEDGED'; title: string }
  /** 中止の命令から 5000 ミリ秒、車両の受け取りが確かめられない（DISPATCH-040） */
  | { kind: 'TASK_ABORT_NOT_ACKNOWLEDGED'; title: string }
  /** 取り消したタスクを、その車両がまだ進めている（DISPATCH-041） */
  | { kind: 'TASK_PROGRESS_AFTER_ABORT'; title: string }
  /** 手で完了・失敗にしたタスクを、その車両がまだ進めている（DISPATCH-107） */
  | { kind: 'TASK_PROGRESS_AFTER_FINISH'; title: string };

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
  /** タスクを作る。再発行で、同じタスクからもう作られていたら AlreadyReissuedError を投げる（トランザクションは取り消される） */
  create(task: NewTask): Promise<TaskRecord>;
  /** 今の状態が from のときだけ書き換え、書き換えたあとのタスクを返す（書き換えなかったら null） */
  updateIf(taskId: string, from: TaskStatus, change: TaskChange): Promise<TaskRecord | null>;
  /**
   * 車両からの進捗。終わっていない（完了・失敗・取り消し済みでない）ときで、まだその車両に割り当てているときだけ書き換える。ロックは取らない
   * （読んだあとに割り当て待ちに戻していたら書かない。DISPATCH-027）
   */
  reportProgressIfUnfinished(taskId: string, vehicleId: string, change: TaskChange & { status: TaskStatus }): Promise<boolean>;
  /** 割り当て済みで、その車両に割り当てているときだけ、割り当て待ちに戻す（割り当て先を空にする） */
  revertToPendingIf(taskId: string, vehicleId: string): Promise<boolean>;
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
  findTask(taskId: string): Promise<TaskRecord | null>;
  findVehicle(vehicleId: string): Promise<VehicleRecord | null>;
  /** その車両が受け持っている（割り当て済み・実行中の）タスクの数 */
  countActiveForVehicle(vehicleId: string): Promise<number>;
  /** 割り当て済みのタスクと、割り当てた時刻（タスクの履歴の最後の割り当て。無ければ null） */
  assignedTasks(): Promise<{ id: string; title: string; assignedVehicleId: string; assignedAt: Date | null }[]>;
  /** そのユーザーがいるか（作成者に記録してよいか） */
  userExists(userId: string): Promise<boolean>;
  /** そのタスクからもう再発行したか */
  isReissued(sourceTaskId: string): Promise<boolean>;
  listTasks(query: TaskListQuery): Promise<TaskView[]>;
  /** タスク1件と履歴（古い順）。無ければ null */
  taskDetail(taskId: string): Promise<TaskDetail | null>;
}

/** 自動割り当てが使う設定（設定と承認のコンテキストが持つ値） */
export interface DispatchSettings {
  /** 設定「自動割り当て」が ON か（一度も保存していなければ OFF） */
  autoDispatchEnabled(): Promise<boolean>;
  /** 割り当てない電池残量（battMin）・バッテリー警告（battWarn）[%] */
  batteryThresholds(): Promise<{ battMin: number; battWarn: number }>;
  /** 全車両が使っている地図 */
  activeMapId(): Promise<string>;
  /** 設定「稼働時間帯」。幅の外はタスクを割り当てない（SETTINGS-105） */
  operatingHours(): Promise<OperatingHours>;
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

/** 緊急停止（安全のコンテキスト。画面から押すのと同じ口を、操作した人を「運行管理システム」として呼ぶ） */
export interface EmergencyStopper {
  emergencyStop(vehicleId: string): Promise<void>;
}

/** 車両の記録 */
export interface VehicleLog {
  record(vehicleId: string, event: VehicleLogEvent): Promise<void>;
}
