// safety/wording.ts
// 【仮置き】安全の言葉の表。domain と application はコードで返し、ここで今までと同じ日本語の文にする（記録・画面への返事）。
// frontend で文にする形へ移すのは、返事と DB の形が変わるので別の PR（docs/architecture.md の 11章・12.3。dispatch/wording.ts と同じ）
import { RELEASE_LOG_PREFIX, type ReleaseRefusal } from '@ve-con/domain';
import type { SafetyLogEvent } from './application/ports';

/** 理由の無い緊急停止の知らせの、既定の理由 */
export const DEFAULT_EMERGENCY_REASON = '障害物接近による緊急制動';

// 「緊急状態を解除」したときの記録の書き出しは、画面も使うので domain に置く（safety/emergency.ts）
export { RELEASE_LOG_PREFIX };

export function safetyLogEntry(event: SafetyLogEvent): { level: 'INFO' | 'ERROR'; message: string } {
  switch (event.kind) {
    case 'EMERGENCY_REPORTED':
      return { level: 'ERROR', message: `緊急停止: ${event.reason}` };
    case 'WEB_ESTOP':
      return { level: 'ERROR', message: `Webから緊急停止を指示しました（操作: ${event.actorName}）` };
    case 'RELEASED':
      return { level: 'INFO', message: `${RELEASE_LOG_PREFIX}（${event.held ? '移動は一時停止のまま・' : ''}操作: ${event.actorName}）` };
    case 'ESTOP_UNDELIVERED':
      return { level: 'ERROR', message: estopUndeliveredText(event.vehicleId) };
    case 'ESTOP_DELIVERED':
      return { level: 'INFO', message: `車両 ${event.vehicleId} に緊急停止が届きました` };
  }
}

/** 緊急停止が届いていない（車両の記録・画面の赤い帯・管理者のベルに同じ文を出す。FLEET-036） */
export const estopUndeliveredText = (vehicleId: string) => `車両 ${vehicleId} に緊急停止が届いていません`;

export const SAFETY_ERRORS: Record<ReleaseRefusal | 'NO_VEHICLE_ID', string> = {
  VIEWER_CANNOT_RELEASE: '閲覧のみの権限では解除できません',
  NO_VEHICLE_ID: '車両IDが指定されていません',
  VEHICLE_NOT_FOUND: '車両が見つかりません',
  NOT_IN_EMERGENCY: 'この車両は緊急状態ではありません',
};

export const ESTOP_NOT_DELIVERED = '車両との通信網につながっていないため、停止命令がまだ車両に届いていません';
export const ESTOP_FAILED = '緊急停止の送信に失敗しました';
export const RELEASE_NOT_DELIVERED = 'MQTTブローカーに接続されていないため、解除命令がまだ車両に届いていません';
export const RELEASE_FAILED = '緊急状態の解除に失敗しました';
export const RELEASE_HELD_NOTE = '移動は一時停止のままです。周りを確認してから「▶ 再開」を押すと、続きを走ります';
