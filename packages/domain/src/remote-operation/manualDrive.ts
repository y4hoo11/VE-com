// remote-operation/manualDrive.ts
// 手動操縦（WASD）のルール：だれが操縦してよいか（占有）、速さの上限、途切れたとき・操作が無いときのタイムアウト。
// backend の remote-operation/manualDriveService.ts から移した（今のまま）。何にも依存しない。理由はコードで返す
//
// 「操縦を始める」から「操縦をやめる」までを1回の操縦（セッション）とし、操縦中は、ほかの画面からその車両を操縦できない

export const MAX_LINEAR = 0.3; // m/s（前後の速さの上限）
export const MAX_ANGULAR = 1.0; // rad/s（回る速さの上限）
/** 動いている最中に、これだけ画面から届かなければ車両を止める（通信が切れたなど）[ms] */
export const MOVE_TIMEOUT_MS = 600;
/** これだけ何も操作がなければ、操縦を終わりにする（始めたまま忘れたとき）[ms] */
export const IDLE_TIMEOUT_MS = 3 * 60 * 1000;

/** 速さを上限で切り、小数2桁に丸める */
export function clampSpeed(v: number, max: number): number {
  return Math.round(Math.max(-max, Math.min(max, v)) * 100) / 100;
}

/** 操縦中の人（1台に1人） */
export interface DriveSession {
  vehicleId: string;
  userId: string;
  username: string;
  /** 操縦している画面（Socket.IO の接続） */
  screenId: string;
  /** 最後に操作が届いた時刻 [ms] */
  lastAt: number;
  /** いま速さを送っているか */
  moving: boolean;
}

/** 操縦できない理由 */
export type DriveRefusal =
  | { code: 'VIEWER_CANNOT_DRIVE' }
  | { code: 'NO_VEHICLE_ID' }
  | { code: 'OCCUPIED'; by: string }
  | { code: 'VEHICLE_NOT_FOUND' }
  | { code: 'VEHICLE_OFFLINE' }
  | { code: 'VEHICLE_IN_EMERGENCY' }
  | { code: 'VEHICLE_HAS_TASK' }
  /** 地点へ移動・ホームへ戻るの途中（REMOTE-076） */
  | { code: 'VEHICLE_MOVING' }
  | { code: 'INVALID_SPEED' };

/** ほかの画面が操縦中なら、その理由（同じ画面なら null） */
export function occupiedBy(current: DriveSession | undefined, screenId: string): DriveRefusal | null {
  return current && current.screenId !== screenId ? { code: 'OCCUPIED', by: current.username } : null;
}

/** 車両の状態から、操縦を始めて（続けて）よいか */
export interface DriveVehicleFacts {
  /** 車両の状態（未登録なら null） */
  status: string | null;
  /** 異常停止中でも、原因が自動で戻るものだけか（安全の分類。安全に問い合わせる。異常停止中のときだけ読む） */
  recoverable: () => Promise<boolean>;
  /** 解除待ちの緊急停止があるか（Web から緊急停止をかけた直後で、車両の知らせがまだ届いていないときも true。REMOTE-068） */
  latched: () => boolean;
  /** 受け持っている（割り当て済み・実行中の）タスクの数 */
  activeTasks: () => Promise<number>;
  /** やりかけの移動（地点へ移動・ホームへ戻るなど）があるか。まだ分からなければ null */
  pendingMove: () => boolean | null;
}

/**
 * 車両の状態だけで、操縦を続けられないか（だめなら理由）。順番：通信断 → 異常停止中。
 * 始めるとき（decideDrive）と、操縦の途中で車両の状態が変わったとき（REMOTE-064）に使う
 */
export async function decideDriveByVehicleState(facts: Pick<DriveVehicleFacts, 'status' | 'recoverable' | 'latched'>): Promise<DriveRefusal | null> {
  if (facts.status === 'OFFLINE') return { code: 'VEHICLE_OFFLINE' };
  if (facts.latched()) return { code: 'VEHICLE_IN_EMERGENCY' };
  if (facts.status === 'ERROR' && !(await facts.recoverable())) return { code: 'VEHICLE_IN_EMERGENCY' };
  return null;
}

/**
 * 操縦を始めてよいか（だめなら理由）。順番：役割 → 車両ID → 占有 → 車両の有無 → 通信断 → 異常停止中 → タスク → やりかけの移動。
 * 自己位置を見失った・障害物で進めないなど自動で戻る異常のときは、手で動かして立て直せるようにする。
 * やりかけの移動は、始めるときだけ見る（操縦中は地点へ移動を送れない：REMOTE-004。古い知らせで操縦を打ち切らないため）。
 * あるか分からない（PC1 の定期報告がまだ届いていない）ときは、断らない
 */
export async function decideDrive(
  input: { role: string; vehicleId: string; screenId: string; current: DriveSession | undefined },
  vehicle: () => Promise<DriveVehicleFacts>,
): Promise<DriveRefusal | null> {
  if (input.role === 'VIEWER') return { code: 'VIEWER_CANNOT_DRIVE' };
  if (!input.vehicleId) return { code: 'NO_VEHICLE_ID' };
  const occupied = occupiedBy(input.current, input.screenId);
  if (occupied) return occupied;
  const facts = await vehicle();
  if (facts.status === null) return { code: 'VEHICLE_NOT_FOUND' };
  const byState = await decideDriveByVehicleState(facts);
  if (byState) return byState;
  if ((await facts.activeTasks()) > 0) return { code: 'VEHICLE_HAS_TASK' };
  if (!input.current && facts.pendingMove() === true) return { code: 'VEHICLE_MOVING' };
  return null;
}

/** 見回りで、その操縦をどうするか */
export type DriveTimeout = 'STOP_MOVING' | 'END_SESSION' | null;

/**
 * 見回り（0.2 秒ごと）で、タイムアウトしたか。
 *   - 動いている最中に指示が途切れた：車両は止めるが、操縦は続く（記録は残さない）
 *   - 何も操作が無い：操縦を終わりにする
 * ちょうど境目のときは、まだタイムアウトにしない
 */
export function decideDriveTimeout(s: Pick<DriveSession, 'moving' | 'lastAt'>, now: number): DriveTimeout {
  if (s.moving && now - s.lastAt > MOVE_TIMEOUT_MS) return 'STOP_MOVING';
  if (now - s.lastAt > IDLE_TIMEOUT_MS) return 'END_SESSION';
  return null;
}
