// remote-operation/wording.ts
// 【仮置き】遠隔操作の言葉の表。domain と application はコードで返し、ここで今までと同じ日本語の文にする（記録・画面への返事）。
// frontend で文にする形へ移すのは、返事と DB の形が変わるので別の PR（docs/architecture.md の 11章・12.3。dispatch/wording.ts と同じ）
import type { CommandRefusal, DriveRefusal, VehicleCommand } from '@ve-con/domain';
import type { DriveEndReason, RemoteLogEvent } from './application/ports';

export function driveRefusalText(r: DriveRefusal): string {
  switch (r.code) {
    case 'VIEWER_CANNOT_DRIVE':
      return '閲覧のみの権限では操縦できません';
    case 'NO_VEHICLE_ID':
      return '車両IDが指定されていません';
    case 'OCCUPIED':
      return `${r.by} さんが操縦中です`;
    case 'VEHICLE_NOT_FOUND':
      return '車両が見つかりません';
    case 'VEHICLE_OFFLINE':
      return 'オフラインの車両は操縦できません';
    case 'VEHICLE_IN_EMERGENCY':
      return '異常中の車両は操縦できません。先に緊急状態を解除してください';
    case 'VEHICLE_HAS_TASK':
      return 'タスクを実行中の車両は操縦できません。先にタスクを中止してください';
    case 'INVALID_SPEED':
      return '速度の指定が正しくありません';
  }
}

export const COMMAND_REFUSALS: Record<CommandRefusal, string> = {
  VIEWER_CANNOT_OPERATE: '閲覧のみの権限では操作できません',
  NO_VEHICLE_ID: '車両IDが指定されていません',
  INVALID_COMMAND_TYPE: '命令の種類が正しくありません',
  NO_DESTINATION: '移動先が指定されていません',
  INVALID_POSE: '現在地の指定が正しくありません',
  VEHICLE_NOT_FOUND: '車両が見つかりません',
  VEHICLE_OFFLINE: 'オフラインの車両には送れません',
  VEHICLE_IN_EMERGENCY: '異常中の車両には送れません。先に緊急状態を解除してください',
  MANUAL_DRIVING: '手動操縦中です。操縦をやめてから操作してください',
  VEHICLE_HAS_TASK: 'タスクを実行中です。先にタスクを中止してください',
  TASK_NOT_PAUSED: 'タスクを実行中です。先に一時停止してください',
};

export const DRIVE_NOT_DELIVERED = '車両との通信網につながっていないため、操縦の命令が車両に届いていません';
export const COMMAND_NOT_DELIVERED = '車両との通信網につながっていないため、命令がまだ車両に届いていません';
export const DRIVE_START_FAILED = '手動操縦を始められませんでした';
export const DRIVE_FAILED = '手動操縦の命令を送れませんでした';
export const COMMAND_FAILED = '命令を送れませんでした';

/** 地点へ移動の行き先が、使用する地図に無い（REMOTE-079。タスクを作るときの DISPATCH-135 と同じ形の文） */
export const unknownWaypointText = (target: string, mapId: string) => `行き先「${target}」が地図 ${mapId} にありません`;

/** 命令の説明（記録に残す） */
export function commandDescription(c: VehicleCommand): string {
  switch (c.type) {
    case 'PAUSE':
      return '一時停止';
    case 'RESUME':
      return '再開';
    case 'CONFIRM':
      return '積み降ろし完了';
    case 'RETURN_HOME':
      return 'ホームへ戻る';
    case 'GOTO':
      return 'target' in c ? `${c.target} へ移動` : `(${c.x.toFixed(2)}, ${c.y.toFixed(2)}) へ移動`;
    case 'SET_POSE':
      return `現在地を設定（x ${c.x.toFixed(2)} / y ${c.y.toFixed(2)} / 向き ${Math.round((c.theta * 180) / Math.PI)}°）`;
  }
}

function endReasonText(r: DriveEndReason): string {
  switch (r.code) {
    case 'EMERGENCY_STOP':
      return '緊急停止';
    case 'SCREEN_DISCONNECTED':
      return '画面の接続が切れた';
    case 'IDLE_TIMEOUT':
      return '操作がなかった';
    case 'REFUSED':
      return driveRefusalText(r.refusal);
  }
}

/** 一時停止が 10 分続いている（車両の記録と、オペレーター・管理者への知らせに同じ文を出す。REMOTE-072） */
export const pauseTooLongText = (vehicleName: string) => `${vehicleName} は一時停止が 10 分続いています`;

export function remoteLogEntry(event: RemoteLogEvent): { level: 'INFO' | 'WARN'; message: string; details?: Record<string, unknown> } {
  switch (event.kind) {
    case 'DRIVE_STARTED':
      return { level: 'INFO', message: `手動操縦を開始しました（操作: ${event.actorName}）` };
    case 'DRIVE_ENDED': {
      const why = event.reason ? `${endReasonText(event.reason)}・` : '';
      return { level: 'INFO', message: `手動操縦を終了しました（${why}操作: ${event.actorName}）` };
    }
    case 'COMMAND_SENT':
      return { level: 'INFO', message: `${commandDescription(event.command)}を指示しました（操作: ${event.actorName}）` };
    case 'PAUSE_TOO_LONG':
      // 技術の詳細に、役割を選んでベルに出す知らせだという印を付ける（画面は、この記録からはベルに出さない。オペレーターと管理者には別に届く）
      return { level: 'WARN', message: pauseTooLongText(event.vehicleName), details: { kind: 'NOTICE', notice: 'PAUSE_TOO_LONG' } };
  }
}
