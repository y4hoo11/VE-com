// remote-operation/vehicleCommand.ts
// 画面からの単発の命令（一時停止・再開・積み降ろし完了・地点へ移動・ホームへ戻る・現在地の設定）のルール。
// backend の remote-operation/vehicleCommandService.ts から移した（今のまま）。何にも依存しない。理由はコードで返す

export const COMMAND_TYPES = ['PAUSE', 'RESUME', 'CONFIRM', 'GOTO', 'RETURN_HOME', 'SET_POSE'] as const;
export type CommandType = (typeof COMMAND_TYPES)[number];

/** タスク実行中・手動操縦中には送らない命令（車両が別の行き先に動き出してしまうため） */
export const MOVE_COMMANDS: readonly CommandType[] = ['GOTO', 'RETURN_HOME', 'SET_POSE'];

/** 送る命令（車両への形は backend の出口が決める） */
export type VehicleCommand =
  | { type: 'PAUSE' | 'RESUME' | 'CONFIRM' | 'RETURN_HOME' }
  | { type: 'GOTO'; target: string }
  | { type: 'GOTO'; x: number; y: number }
  | { type: 'SET_POSE'; x: number; y: number; theta: number };

export type CommandRefusal =
  | 'VIEWER_CANNOT_OPERATE'
  | 'NO_VEHICLE_ID'
  | 'INVALID_COMMAND_TYPE'
  | 'NO_DESTINATION'
  | 'INVALID_POSE'
  | 'VEHICLE_NOT_FOUND'
  | 'VEHICLE_OFFLINE'
  | 'VEHICLE_IN_EMERGENCY'
  | 'MANUAL_DRIVING'
  | 'VEHICLE_HAS_TASK';

const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** 画面から届いた中身を、命令に直す（役割・車両ID・種類・中身の順に確かめる） */
export function readVehicleCommand(role: string, data: unknown): { vehicleId: string; command: VehicleCommand } | { refusal: CommandRefusal } {
  if (role === 'VIEWER') return { refusal: 'VIEWER_CANNOT_OPERATE' };
  const d = (data ?? {}) as Record<string, unknown>;
  const vehicleId = typeof d.vehicleId === 'string' ? d.vehicleId : '';
  const type = d.type as CommandType;
  if (!vehicleId) return { refusal: 'NO_VEHICLE_ID' };
  if (!COMMAND_TYPES.includes(type)) return { refusal: 'INVALID_COMMAND_TYPE' };
  switch (type) {
    case 'GOTO': {
      const target = typeof d.target === 'string' ? d.target.trim() : '';
      const x = num(d.x);
      const y = num(d.y);
      if (target) return { vehicleId, command: { type, target } };
      if (x != null && y != null) return { vehicleId, command: { type, x, y } };
      return { refusal: 'NO_DESTINATION' };
    }
    case 'SET_POSE': {
      const x = num(d.x);
      const y = num(d.y);
      const theta = num(d.theta);
      if (x == null || y == null || theta == null) return { refusal: 'INVALID_POSE' };
      return { vehicleId, command: { type, x, y, theta } };
    }
    default:
      return { vehicleId, command: { type } };
  }
}

/** 車両について、命令を決めるのに要ること（必要なときだけ読む） */
export interface CommandVehicleFacts {
  status: string | null;
  /** 異常停止中でも、原因が自動で戻るものだけか（安全に問い合わせる） */
  recoverable: () => Promise<boolean>;
  /** 解除待ちの緊急停止があるか（Web から緊急停止をかけた直後で、車両の知らせがまだ届いていないときも true） */
  latched: () => boolean;
  isManualDriving: () => boolean;
  activeTasks: () => Promise<number>;
}

/**
 * 車両の状態から、その命令を送ってよいか。
 * 異常停止中・解除待ちの緊急停止があるときは送らない（REMOTE-003・058）。ただし次は送る：
 *   - 一時停止（止める命令は断らない。自然に戻る異常の原因が消えて走り出す前に止めておける：REMOTE-077）
 *   - 自己位置を見失った・障害物で進めないなど自動で戻る異常だけのときの「現在地の設定」（REMOTE-006）
 */
export async function decideVehicleCommand(command: VehicleCommand, facts: CommandVehicleFacts): Promise<CommandRefusal | null> {
  if (facts.status === null) return 'VEHICLE_NOT_FOUND';
  if (facts.status === 'OFFLINE') return 'VEHICLE_OFFLINE';
  if (command.type === 'PAUSE') return null;
  if (facts.latched()) return 'VEHICLE_IN_EMERGENCY';
  if (facts.status === 'ERROR' && !(command.type === 'SET_POSE' && (await facts.recoverable()))) return 'VEHICLE_IN_EMERGENCY';
  if (MOVE_COMMANDS.includes(command.type)) {
    if (facts.isManualDriving()) return 'MANUAL_DRIVING';
    if ((await facts.activeTasks()) > 0) return 'VEHICLE_HAS_TASK';
  }
  return null;
}
