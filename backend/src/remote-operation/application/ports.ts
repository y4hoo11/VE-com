// remote-operation/application/ports.ts
// 遠隔操作（手動操縦・単発の命令）の application が外を呼ぶ口（ポート）。実装は remote-operation/outbound/、組み立ては main/remoteOperation.ts。
// application は Prisma・MQTT・socket.io を import しない（docs/architecture.md の 11・12章）。
// 遠隔操作は車両の状態を書き換えない（読むだけ。写しを書くのは車両の状態監視と安全）
import type { DriveRefusal, DriveSession, VehicleCommand, VehicleStatus } from '@ve-con/domain';

export type { Clock } from '../../shared/application/clock';
export type { Logger } from '../../shared/application/logger';

export interface RemoteVehicles {
  /** 車両の状態。未登録なら null */
  findStatus(vehicleId: string): Promise<VehicleStatus | null>;
  /** 受け持っている（割り当て済み・実行中の）タスクの数 */
  countActiveTasks(vehicleId: string): Promise<number>;
}

/** 車両の表示名（一時停止が続いたときの文に入れる。REMOTE-072） */
export interface VehicleNames {
  /** 表示名。未登録なら null */
  findName(vehicleId: string): Promise<string | null>;
}

/** 使用する地図と、その地点（地点へ移動の行き先を、送る前に確かめる。REMOTE-079） */
export interface RemoteMap {
  activeMapId(): Promise<string>;
  /** その地図に、その名前（または別名）の地点があるか */
  hasWaypoint(mapId: string, name: string): boolean;
}

/** 操縦中の人（車両ごと。今はメモリ。docs/architecture.md の 11.1 の表） */
export interface DriveSessionStore {
  get(vehicleId: string): DriveSession | undefined;
  set(session: DriveSession): void;
  delete(vehicleId: string): void;
  all(): DriveSession[];
}

/** 車両への命令（MQTT の送信）。送るだけで、届いたかは待たない */
export interface RemoteCommands {
  isConnected(): boolean;
  manualDrive(vehicleId: string, linear: number, angular: number): void;
  send(vehicleId: string, command: VehicleCommand): void;
}

/** 異常停止中でも立て直しの操作（現在地の設定・手動操縦）を許すか（安全のコンテキスト。main/ で渡す） */
export interface EmergencyRecovery {
  allowsRecovery(vehicleId: string): Promise<boolean>;
  /** 解除待ちの緊急停止があるか（車両の知らせの前でも） */
  hasLatched(vehicleId: string): boolean;
}

/** 車両の記録に残す出来事（文は remote-operation/wording.ts） */
export type RemoteLogEvent =
  | { kind: 'DRIVE_STARTED'; actorName: string }
  /** reason … 操縦をやめた理由（「操縦をやめる」を押したときは無し） */
  | { kind: 'DRIVE_ENDED'; actorName: string; reason: DriveEndReason | null }
  | { kind: 'COMMAND_SENT'; command: VehicleCommand; actorName: string }
  /** 一時停止を送ってから 10 分たっても再開を送っていない（REMOTE-072） */
  | { kind: 'PAUSE_TOO_LONG'; vehicleName: string };

/** 操縦が終わった理由（押した「やめる」以外） */
export type DriveEndReason =
  | { code: 'EMERGENCY_STOP' }
  | { code: 'SCREEN_DISCONNECTED' }
  | { code: 'IDLE_TIMEOUT' }
  /** 操縦の途中で、操縦できない状態になった */
  | { code: 'REFUSED'; refusal: DriveRefusal };

/** 車両の記録（書いて、すぐ画面に知らせる） */
export interface RemoteVehicleLog {
  record(vehicleId: string, event: RemoteLogEvent): Promise<void>;
}

/** 役割を選んで、ログインしている人のベルに知らせる口（残さない。REMOTE-072） */
export interface RemoteNotices {
  /** 一時停止が 10 分続いている（オペレーターと管理者に、警告として） */
  pauseTooLong(vehicleId: string, vehicleName: string): void;
}
