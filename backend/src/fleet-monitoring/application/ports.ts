// fleet-monitoring/application/ports.ts
// 車両の状態監視の application が外を呼ぶ口（ポート）。実装は fleet-monitoring/outbound/、組み立ては main/fleetMonitoring.ts（docs/architecture.md の 11・12章）。
// application は Prisma・MQTT・Express・socket.io を import しない。
//
// ロックと書き換え（11.1）：
//   - 定期報告で写しを書き換えるときは、前の shared/mqttService.ts と同じく、トランザクションにしない（今の状態を読み、domain で決めて書く。TelemetryWriter）。
//     同じ車両の定期報告は MQTT の受信の列で1つずつ走る（shared/mqttInbox.ts）
//   - 車両の削除も、車両の行をロックしてから受け持ちのタスクを数える（ロックの順番は運行管理と同じ 車両 → タスク）
//   - 通信断にする・テスト用の切り替えは「今の状態が X のときだけ」の条件付きで書く
import type { VehicleStatus } from '@ve-con/domain';
import type { UnitOfWork } from '../../shared/application/unitOfWork';

export type { Clock } from '../../shared/application/clock';
export type { Logger } from '../../shared/application/logger';
import type { WrittenVehicleLog } from '../../shared/application/vehicleLog';
export type { WrittenVehicleLog };

/** 車両の写し（画面に返す項目。DB の vehicles の1行と同じ） */
export interface VehicleRecord {
  id: string;
  name: string;
  status: VehicleStatus;
  batteryLevel: number | null;
  currentX: number | null;
  currentY: number | null;
  currentTheta: number | null;
  currentMapId: string | null;
  lastHeartbeat: Date | null;
  cameraUrl: string | null;
  camera2Url: string | null;
  createdAt: Date;
  updatedAt: Date;
}

/** 定期報告で書き換える項目（undefined の項目は変えない） */
export interface TelemetryChange {
  batteryLevel?: number;
  status?: VehicleStatus;
  currentX?: number;
  currentY?: number;
  currentTheta?: number;
  /** 今のまま、届いた値を確かめずに使う（空なら変えない） */
  currentMapId?: unknown;
  /** 状態の入った定期報告のときだけ渡す（FLEET-083） */
  lastHeartbeat?: Date;
}

/** 未登録の車両から定期報告が届いたときに作る項目（今のまま、届いた値を確かめずに使うものがある） */
export interface TelemetryNewVehicle {
  name: unknown;
  batteryLevel: number;
  /** 届いた値を確かめずに使う（形の違う値は DB が断る） */
  status: unknown;
  currentX: unknown;
  currentY: unknown;
  currentTheta: unknown;
  currentMapId: unknown;
  lastHeartbeat: Date;
}

// ---- UnitOfWork の中 ----

export interface FleetVehicleRepository {
  /** 車両の行をロックする。無ければ false */
  lock(vehicleId: string): Promise<boolean>;
  /** その車両が受け持っている（割り当て済み・実行中の）タスクの数 */
  countActiveTasks(vehicleId: string): Promise<number>;
  delete(vehicleId: string): Promise<void>;
}

export interface FleetRepositories {
  vehicles: FleetVehicleRepository;
}

export type FleetUnitOfWork = UnitOfWork<FleetRepositories>;

// ---- トランザクションの外 ----

/** 定期報告を写す口（トランザクションにしない） */
export interface TelemetryWriter {
  findStatus(vehicleId: string): Promise<VehicleStatus | null>;
  /** 定期報告を写す（無ければ作る）。書いたあとの写しを返す */
  upsertFromTelemetry(vehicleId: string, change: TelemetryChange, create: TelemetryNewVehicle): Promise<VehicleRecord>;
}

export interface FleetVehicles {
  findById(vehicleId: string): Promise<VehicleRecord | null>;
  exists(vehicleId: string): Promise<boolean>;
  /** 全車両（ID の順） */
  list(): Promise<VehicleRecord[]>;
  /** 1台と、受け持ったタスク（新しい順に10件）。画面にそのまま返す形。無ければ null */
  detail(vehicleId: string): Promise<unknown | null>;
  /** 通信の途切れを見張る状態で、最後の定期報告が deadline より前（または無い）車両。excluded は除く */
  findStale(deadline: Date, excluded: readonly string[]): Promise<string[]>;
  /** 上と同じ条件のときだけ通信断にする（確認している間に定期報告が届いた車両は変えない） */
  markOfflineIfStale(vehicleId: string, deadline: Date, excluded: readonly string[]): Promise<boolean>;
  /** keep の状態でなければ通信断にする */
  markOfflineUnless(vehicleId: string, keep: readonly VehicleStatus[]): Promise<boolean>;
  create(vehicle: { id: string; name: string; status: VehicleStatus; cameraUrl: string | null | undefined; camera2Url: string | null | undefined }): Promise<VehicleRecord>;
  /** 表示名とカメラの URL を書き換える（undefined の項目は変えない） */
  update(vehicleId: string, change: { name: string; cameraUrl: string | null | undefined; camera2Url: string | null | undefined }): Promise<VehicleRecord>;
  /** 今の状態が from のときだけ書き換え、書き換えたあとの写しを返す（書き換えなかったら null） */
  changeStatusIf(vehicleId: string, from: VehicleStatus, change: { status: VehicleStatus; lastHeartbeat?: Date }): Promise<VehicleRecord | null>;
}

/** 車両の記録の一覧の絞り込み */
export interface VehicleLogQuery {
  vehicleId?: string;
  levels: readonly string[];
  from?: Date;
  to?: Date;
  q?: string;
  limit: number;
  offset: number;
}

export interface VehicleLogView {
  id: string;
  vehicleId: string;
  level: string;
  message: string;
  details: unknown;
  timestamp: string;
}

/** 古い車両の記録を消す口（SETTINGS-103） */
export interface VehicleLogCleaner {
  /** その時刻より前の車両の記録を消し、消した件数を返す（削除した車両の記録も消す） */
  deleteBefore(time: Date): Promise<number>;
}

export interface VehicleLogReader {
  /** 新しい順。条件に合う全件数も返す */
  list(query: VehicleLogQuery): Promise<{ logs: VehicleLogView[]; total: number }>;
}

/** やりかけの移動があるか（車両ごと。今はメモリ。docs/architecture.md の 11.1 の表） */
export interface PendingMoveStore {
  set(vehicleId: string, pending: boolean): void;
  /** まだ分からない（PC1 の定期報告を受け取っていない）ときは null */
  get(vehicleId: string): boolean | null;
}

/** 車両が一時停止中だと知らせてきているか（車両ごと。最後に届いた定期報告。今はメモリ。docs/architecture.md の 11.1 の表） */
export interface PausedStore {
  set(vehicleId: string, paused: boolean): void;
  /** まだ分からない（一時停止かどうかを含む定期報告を受け取っていない）ときは null */
  get(vehicleId: string): boolean | null;
}

/** 【仮】テスト用に手でオンラインにした車両（通信の途切れを見張らない。今はメモリ） */
export interface TestOnlineStore {
  set(vehicleId: string, on: boolean): void;
  list(): string[];
}

/** 安全が覚えている異常の原因（安全のコンテキスト。main/ で渡す） */
export interface EmergencyCauses {
  /** 車両が異常以外を知らせた：自動で戻る原因を忘れる（解除の操作が要る原因は、解除されるまで残す。FLEET-003・009） */
  forgetRecovered(vehicleId: string): void;
  /** 解除の操作が要る原因を覚えているか（FLEET-009） */
  hasLatched(vehicleId: string): boolean;
  /** 車両が定期報告で異常停止中を知らせた：緊急停止を送り直していたら、届いたのでやめる（FLEET-037。待たない） */
  stoppedReported(vehicleId: string): void;
}

/** 車両の記録に残す出来事（文は fleet-monitoring/wording.ts） */
export type FleetLogEvent =
  | { kind: 'BACK_ONLINE' }
  | { kind: 'PC1_DISCONNECTED' }
  | { kind: 'HEARTBEAT_LOST'; afterMs: number }
  | { kind: 'MAP_SWITCH'; level: 'INFO' | 'WARN' | 'ERROR'; state: string; mapId: unknown; reason: string | null; details: Record<string, unknown> }
  | { kind: 'TEST_ONLINE'; online: boolean; actorName: string }
  | { kind: 'KEPT_IN_EMERGENCY'; vehicleName: string };

/** 車両の記録（DB の vehicle_logs）に書く。画面への知らせは、ユースケースがイベントで送る */
export interface FleetVehicleLog {
  write(vehicleId: string, event: FleetLogEvent): Promise<WrittenVehicleLog>;
}
