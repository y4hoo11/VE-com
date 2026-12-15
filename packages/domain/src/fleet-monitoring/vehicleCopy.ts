// fleet-monitoring/vehicleCopy.ts
// 車両の状態の写し（docs/architecture.md の 10.2）を、届いた事実からどう更新するかのルール。何にも依存しない。
// 表は spec/fleet-monitoring/states/vehicle.md。中身は backend の shared/mqttService.ts・heartbeatService.ts から移した（今のまま）
import { VehicleStatus } from '../dispatch/vehicle.js';

const STATUSES: readonly string[] = Object.values(VehicleStatus);
const isVehicleStatus = (s: unknown): s is VehicleStatus => typeof s === 'string' && STATUSES.includes(s);

/** 定期報告で写しをどう変えるか */
export interface TelemetryStatusUpdate {
  /** 写しの状態をこれにする（undefined なら変えない） */
  next: VehicleStatus | undefined;
  /** 通信断から戻した（記録に残す） */
  backOnline: boolean;
  /** 異常以外が届いたが、解除の操作が要る異常なので異常停止中のままにした（記録に残す。FLEET-009） */
  keptInEmergency: boolean;
}

/** 定期報告が、異常の原因が消えたこと（異常以外の状態）を知らせているか（ラッチしない異常から自動で戻った） */
export function telemetryClearsEmergency(sent: unknown): boolean {
  return isVehicleStatus(sent) && sent !== VehicleStatus.ERROR;
}

/**
 * 定期報告（telemetry）の status から、写しの状態を決める（FLEET-002〜008）。
 *   - 届いた状態があれば、そのまま写す
 *   - 状態の無い報告（車体の安全装置・ラズパイ）は、状態を変えない。通信断からも戻さない（FLEET-005）
 *     自律走行PC が止まっていても届くため。通信断から戻すのは、自律走行PC からの状態の入った報告だけ（FLEET-008）
 *   - 異常停止中の車両が異常以外を知らせても、解除の操作が要る異常を覚えていれば、異常停止中のままにする（FLEET-009）。
 *     自律走行PC は緊急停止を自分のメモリにしか覚えておらず、再起動すると待機中と知らせてくるため。自然に戻る異常だけなら、届いた状態にする（FLEET-003）
 * 異常の原因が消えたか（異常以外が届いた）は telemetryClearsEmergency（届いたその場で見る）
 * prev は今の写しの状態（未登録なら null）。latched は、解除の操作が要る異常を覚えているか
 */
export function telemetryStatusUpdate(prev: VehicleStatus | null, sent: unknown, latched = false): TelemetryStatusUpdate {
  const sentStatus = isVehicleStatus(sent) ? sent : undefined;
  if (latched && prev === VehicleStatus.ERROR && sentStatus !== undefined && sentStatus !== VehicleStatus.ERROR) {
    return { next: undefined, backOnline: false, keptInEmergency: true };
  }
  const backOnline = prev === VehicleStatus.OFFLINE && sentStatus !== undefined && sentStatus !== VehicleStatus.OFFLINE;
  return { next: sentStatus, backOnline, keptInEmergency: false };
}

/**
 * 未登録の車両から定期報告が届いて登録するときの状態（FLEET-001・007）。
 * 今のコードは、届いた status を確かめずに（文字でなくても）使い、無ければ待機中にする（形の違う値は DB が断り、登録されない）
 */
export function statusForNewVehicle(sent: unknown): unknown {
  return sent || VehicleStatus.IDLE;
}

/**
 * PC1 の定期報告から、やりかけの移動（タスク・地点へ移動・待ち行列）があるかを読む。
 * PC1 の報告には taskId・goal が入っている（ラズパイの分には無い）。入っていなければ分からない（undefined。前の値のまま）
 */
export function pendingMoveFromTelemetry(m: { taskId?: unknown; goal?: unknown; queued?: unknown }): boolean | undefined {
  if (!('taskId' in m) && !('goal' in m)) return undefined;
  return !!m.taskId || !!m.goal || Number(m.queued) > 0;
}

// ---- 通信の途切れ ----

/** これだけ定期報告が来なければ通信断にする [ms] */
export const OFFLINE_AFTER_MS = 5000;

/** 通信の途切れを見張る状態（異常停止中は、人が確かめて解除するまで残すので見張らない。FLEET-021） */
export const HEARTBEAT_WATCHED_STATUSES: readonly VehicleStatus[] = [VehicleStatus.IDLE, VehicleStatus.RUNNING, VehicleStatus.CHARGING];

/** 最後の定期報告がこれより前なら通信断にする（境目ちょうどは、まだ通信断にしない） */
export function heartbeatDeadline(now: Date): Date {
  return new Date(now.getTime() - OFFLINE_AFTER_MS);
}

/** 定期報告が途切れたとみなすか（FLEET-022） */
export function isHeartbeatStale(status: VehicleStatus, lastHeartbeat: Date | null, now: Date): boolean {
  return HEARTBEAT_WATCHED_STATUSES.includes(status) && (lastHeartbeat === null || lastHeartbeat < heartbeatDeadline(now));
}

/**
 * 車両との接続が切れた（PC1 の遺言）とき、通信断にしない状態（すでに通信断。FLEET-020）。
 * 異常停止中も通信断にする（車両の今の様子は分からないため。FLEET-125）。異常の原因と解除待ちの緊急停止は、安全が別に覚えたまま
 */
export const DISCONNECT_KEEPS_STATUSES: readonly VehicleStatus[] = [VehicleStatus.OFFLINE];

// ---- 【仮】テスト用のオンライン切り替え ----

export type TestOnlineRefusal = 'IN_EMERGENCY';

/**
 * テスト用に手でオンライン・オフラインにするときの状態。異常停止中は切り替えない。
 * オンラインにするときは、通信断なら待機中にし、ほかの状態ならそのまま
 */
export function decideTestOnline(status: VehicleStatus, online: boolean): { next: VehicleStatus } | { refusal: TestOnlineRefusal } {
  if (status === VehicleStatus.ERROR) return { refusal: 'IN_EMERGENCY' };
  if (!online) return { next: VehicleStatus.OFFLINE };
  return { next: status === VehicleStatus.OFFLINE ? VehicleStatus.IDLE : status };
}

// ---- 地図の切り替えの結果（agv/{id}/map の state）----

export type VehicleLogLevel = 'INFO' | 'WARN' | 'ERROR';

const MAP_LOG_LEVEL: Record<string, VehicleLogLevel> = { PENDING: 'INFO', CHANGED: 'INFO', LOCKED: 'WARN', FAILED: 'ERROR' };

/** 地図の切り替えの結果を、どの重さで記録に残すか（知らない state は残さない：null） */
export function mapSwitchLogLevel(state: unknown): VehicleLogLevel | null {
  return typeof state === 'string' && Object.hasOwn(MAP_LOG_LEVEL, state) ? MAP_LOG_LEVEL[state] : null;
}
