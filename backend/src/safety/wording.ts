// safety/wording.ts
// 【仮置き】安全の言葉の表。domain と application はコードで返し、ここで今までと同じ日本語の文にする（記録・画面への返事）。
// frontend で文にする形へ移すのは、返事と DB の形が変わるので別の PR（docs/architecture.md の 11章・12.3。dispatch/wording.ts と同じ）
import type { ReleaseRefusal } from '@ve-con/domain';
import type { SafetyLogEvent } from './application/ports';

/** 理由の無い緊急停止の知らせの、既定の理由 */
export const DEFAULT_EMERGENCY_REASON = '障害物接近による緊急制動';

/**
 * 「緊急状態を解除」したときの記録の書き出し。
 * 再起動したあとに「解除済みか」を記録から判断するのに使う（safety/outbound/prismaSafety.ts）。変えると古い記録を読めなくなる
 */
export const RELEASE_LOG_PREFIX = '緊急状態を解除しました';

export function safetyLogEntry(event: SafetyLogEvent): { level: 'INFO' | 'ERROR'; message: string } {
  switch (event.kind) {
    case 'EMERGENCY_REPORTED':
      return { level: 'ERROR', message: `緊急停止: ${event.reason}` };
    case 'WEB_ESTOP':
      return { level: 'ERROR', message: `Webから緊急停止を指示しました（操作: ${event.actorName}）` };
    case 'RELEASED':
      return { level: 'INFO', message: `${RELEASE_LOG_PREFIX}（${event.held ? '移動は一時停止のまま・' : ''}操作: ${event.actorName}）` };
  }
}

export const SAFETY_ERRORS: Record<ReleaseRefusal | 'NO_VEHICLE_ID', string> = {
  VIEWER_CANNOT_RELEASE: '閲覧のみの権限では解除できません',
  NO_VEHICLE_ID: '車両IDが指定されていません',
  VEHICLE_NOT_FOUND: '車両が見つかりません',
  NOT_IN_EMERGENCY: 'この車両は緊急状態ではありません',
};

export const ESTOP_NOT_DELIVERED = 'MQTTブローカーに接続されていないため、停止命令がまだ車両に届いていません';
export const ESTOP_FAILED = '緊急停止の送信に失敗しました';
export const RELEASE_NOT_DELIVERED = 'MQTTブローカーに接続されていないため、解除命令がまだ車両に届いていません';
export const RELEASE_FAILED = '緊急状態の解除に失敗しました';
export const RELEASE_HELD_NOTE = '移動は一時停止のままです。周りを確認してから「▶ 再開」を押すと、続きを走ります';
