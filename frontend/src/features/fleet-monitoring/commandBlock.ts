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
