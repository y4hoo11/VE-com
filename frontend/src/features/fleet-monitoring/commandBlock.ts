// 運行操作のボタンを押せないときの理由（ボタンの説明に出す）。押せるなら null
// 一時停止は止める命令なので、異常停止中でも送れる（REMOTE-077）。通信断の車両には届かないので、どの命令も送れない（REMOTE-003）
import type { Vehicle } from '../../shared/store/data';

export type PanelCommand = 'PAUSE' | 'OTHER';

export const OFFLINE_BLOCK = '通信断の車両には送れません';
export const EMERGENCY_BLOCK = '異常停止中は送れません（先に緊急状態を解除してください）';
export const TASK_BLOCK = 'タスクを実行中です。先にタスクを中止してください';

export function commandBlock(v: Pick<Vehicle, 'online' | 'status'>, command: PanelCommand): string | null {
  if (!v.online) return OFFLINE_BLOCK;
  if (command === 'PAUSE') return null;
  return v.status === 'ERROR' ? EMERGENCY_BLOCK : null;
}

/**
 * 現在地の設定を送れないときの理由。条件は地点へ移動と同じで、自己位置を見失っていなくても送れる（用語集「現在地の設定」）。
 *   - 通信断・タスクを持っている（割り当て済み・実行中）なら送れない（REMOTE-003・004）
 *   - 異常停止中でも、原因が自然に戻る異常だけなら送れる。解除が要る原因・分からない原因があれば送れない（REMOTE-006・054）
 * 手動操縦中かどうかは画面では分からないので、運行管理システムが断る（REMOTE-004）
 */
export function poseBlock(v: Pick<Vehicle, 'online' | 'status' | 'err' | 'taskId'>): string | null {
  if (!v.online) return OFFLINE_BLOCK;
  if (v.status === 'ERROR' && !(v.err && !v.err.latched)) return EMERGENCY_BLOCK;
  if (v.taskId) return TASK_BLOCK;
  return null;
}
