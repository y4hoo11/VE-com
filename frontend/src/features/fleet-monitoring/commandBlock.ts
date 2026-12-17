// 運行操作のボタンを押せないときの理由（ボタンの説明に出す）。押せるなら null
// 一時停止は止める命令なので、異常停止中でも送れる（REMOTE-077）。通信断の車両には届かないので、どの命令も送れない（REMOTE-003）
import type { Vehicle } from '../../shared/store/data';

export type PanelCommand = 'PAUSE' | 'OTHER';

export const OFFLINE_BLOCK = '通信断の車両には送れません';
export const EMERGENCY_BLOCK = '異常停止中は送れません（先に緊急状態を解除してください）';

export function commandBlock(v: Pick<Vehicle, 'online' | 'status'>, command: PanelCommand): string | null {
  if (!v.online) return OFFLINE_BLOCK;
  if (command === 'PAUSE') return null;
  return v.status === 'ERROR' ? EMERGENCY_BLOCK : null;
}

export const POSE_TASK_BLOCK = 'タスクを実行中です。先にタスクを中止してください';
export const POSE_MOVING_BLOCK = '移動中は現在地を設定できません';

/**
 * 「現在地を設定する」のボタンを押せないときの理由。押せるなら null
 * 異常停止中でも、原因が自然に戻るものだけなら送れる（REMOTE-006）。解除が要る原因が残っていれば断られる（REMOTE-054）。タスクの途中も断られる（REMOTE-004）。
 * タスクでない移動の途中は、車両が別の場所へ動いている最中なので、画面からは送らせない
 */
export function poseBlock(v: Pick<Vehicle, 'online' | 'status' | 'err' | 'taskId' | 'mode'>): string | null {
  if (!v.online) return OFFLINE_BLOCK;
  if (v.status === 'ERROR' && (!v.err || v.err.latched)) return EMERGENCY_BLOCK;
  if (v.taskId) return POSE_TASK_BLOCK;
  if (v.mode === 'GOTO') return POSE_MOVING_BLOCK;
  return null;
}
