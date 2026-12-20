// safety/application/ports.ts
// 安全（緊急停止）の application が外を呼ぶ口（ポート）。実装は safety/outbound/、組み立ては main/safety.ts（docs/architecture.md の 11・12章）。
// application は Prisma・MQTT・socket.io を import しない。
//
// 状態の書き換え（11.1）：異常停止中にするのは「車両から異常が届いた」事実なのでどの状態からでも書く（markEmergency）。
// 解除で待機中に戻すのは「今が異常停止中のときだけ」（releaseIfInEmergency）。ロックは取らない（車両の行だけを1回で書くため）
import type { VehicleStatus } from '@ve-con/domain';

export type { Clock } from '../../shared/application/clock';
export type { Logger } from '../../shared/application/logger';
import type { WrittenVehicleLog } from '../../shared/application/vehicleLog';
export type { WrittenVehicleLog };

/** 車両（DB の写し）のうち、安全が読む・書くところ */
export interface SafetyVehicles {
  /** 車両の状態。未登録なら null */
  findStatus(vehicleId: string): Promise<VehicleStatus | null>;
  /** 異常停止中にする。未登録なら false */
  markEmergency(vehicleId: string): Promise<boolean>;
  /** 今が異常停止中のときだけ、待機中に戻す。戻したら true */
  releaseIfInEmergency(vehicleId: string): Promise<boolean>;
}

/** 覚えている異常の原因（車両ごと。今はメモリ。docs/architecture.md の 11.1 の表） */
export interface EmergencyCauseStore {
  get(vehicleId: string): ReadonlySet<string> | undefined;
  set(vehicleId: string, causes: ReadonlySet<string>): void;
  delete(vehicleId: string): void;
}

/** 車両の記録から、異常の原因を読み直すための口（覚えていないとき。再起動したあとなど） */
export interface EmergencyHistory {
  /** 最後に「緊急状態を解除」した時刻（無ければ null） */
  lastReleaseAt(vehicleId: string): Promise<Date | null>;
  /** since より新しい異常（ERROR）の記録の code と時刻。新しい順に最大50件 */
  errorsSince(vehicleId: string, since: Date): Promise<{ code: unknown; at: Date }[]>;
}

/** 車両への命令（MQTT の送信）。送るだけで、届いたかは待たない */
export interface SafetyCommands {
  isConnected(): boolean;
  emergencyStop(vehicleId: string): void;
  pause(vehicleId: string): void;
  clearEmergency(vehicleId: string): void;
}

/** やりかけの移動があるか（車両の状態監視が覚えている。まだ分からなければ null） */
export interface PendingMoves {
  pendingMove(vehicleId: string): boolean | null;
}

/** 車両の記録に残す出来事（文は safety/wording.ts） */
export type SafetyLogEvent =
  | { kind: 'EMERGENCY_REPORTED'; reason: string; details: Record<string, unknown> }
  | { kind: 'WEB_ESTOP'; actorName: string }
  | { kind: 'RELEASED'; held: boolean; actorName: string }
  /** 緊急停止の命令から 1000 ミリ秒たっても異常停止中にならない（FLEET-036） */
  | { kind: 'ESTOP_UNDELIVERED'; vehicleId: string }
  /** 送り直していた緊急停止が届いて、異常停止中になった（FLEET-037） */
  | { kind: 'ESTOP_DELIVERED'; vehicleId: string };

/** 車両の記録（DB の vehicle_logs）に書く。画面への知らせは、ユースケースがイベントで送る */
export interface SafetyVehicleLog {
  write(vehicleId: string, event: SafetyLogEvent): Promise<WrittenVehicleLog>;
}
