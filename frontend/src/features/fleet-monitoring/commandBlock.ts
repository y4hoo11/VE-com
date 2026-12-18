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

export const POSE_TASK_BLOCK = 'タスクを実行中です。先に一時停止してください';
export const POSE_MOVING_BLOCK = '移動中は現在地を設定できません。先に一時停止してください';

/**
 * 「現在地を設定する」のボタンを押せないときの理由。押せるなら null
 * 異常停止中でも、原因が自然に戻るものだけなら送れる（REMOTE-006）。解除が要る原因が残っていれば断られる（REMOTE-054）。
 * タスクの途中は、止まっている（一時停止中・異常停止中）ときだけ送れる（REMOTE-080・081）。手動操縦中でも送れる（REMOTE-080）。
 * タスクでない移動の途中も、車両が別の場所へ走っている最中は、画面からは送らせない（今は画面だけが確かめている）
 */
export function poseBlock(v: Pick<Vehicle, 'online' | 'status' | 'err' | 'taskId' | 'mode' | 'paused'>): string | null {
  if (!v.online) return OFFLINE_BLOCK;
  if (v.status === 'ERROR') return !v.err || v.err.latched ? EMERGENCY_BLOCK : null;
  if (v.paused) return null;
  if (v.taskId) return POSE_TASK_BLOCK;
  if (v.mode === 'GOTO') return POSE_MOVING_BLOCK;
  return null;
}
