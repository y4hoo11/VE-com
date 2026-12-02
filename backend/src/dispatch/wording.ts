// dispatch/wording.ts
// 【仮置き】運行管理の言葉の表。domain と application はコード（と値）で返し、ここで今までと同じ日本語の文にする。
// 使うのは入口（応答の文）と出口（履歴・記録に保存する文）。
// 画面の文言は frontend だけで作り、backend はコードを返す・保存する形に移す（docs/architecture.md の 11章・11.4）。
// それは応答と DB の形が変わるので別の PR にする（12.0）。そのときにこのファイルは消す
import type { VehicleBlocker } from '@ve-con/domain';
import type { AutoWaitingReason } from './application/runAutoDispatch';
import type { AssignBasis, TaskHistoryEvent, VehicleLogEvent } from './application/ports';

/** 割り当てられない理由（「この車両は〈理由〉のため割り当てられません」の〈理由〉） */
export function blockerText(b: VehicleBlocker): string {
  switch (b.code) {
    case 'OFFLINE':
      return '通信断';
    case 'ERROR':
      return '異常停止中';
    case 'EMERGENCY_LATCHED':
      return '緊急停止の解除待ち';
    case 'BUSY':
      return 'ほかのタスクの担当中';
    case 'MANUAL_DRIVING':
      return '手動操縦中';
    case 'BATTERY_BELOW_MIN':
      return `電池残量が「割り当てない電池残量」（${b.battMin}%）未満`;
    case 'HEARTBEAT_STALE':
      return '通信が途切れている';
    case 'MOVING':
      return '移動中';
    case 'CHARGING_BELOW_WARN':
      return `充電中（${b.battWarn}% 未満）`;
    case 'OTHER_MAP':
      return `別の地図（${b.mapId}）にいる`;
  }
}

export const cannotAssignText = (b: VehicleBlocker) => `この車両は${blockerText(b)}のため割り当てられません`;

/** 自動割り当てが割り当てていない理由（タスク一覧の autoDispatchNote） */
export function waitingText(r: AutoWaitingReason): string {
  switch (r.code) {
    case 'SCHEDULED_LATER':
      return '予定日時になったら割り当てます';
    case 'START_NOT_ON_MAP':
      return `出発地「${r.location ?? '未設定'}」が地図 ${r.mapId} にありません`;
    case 'TARGET_NOT_ON_MAP':
      return `目的地「${r.location ?? '未設定'}」が地図 ${r.mapId} にありません`;
    case 'NO_FREE_VEHICLE':
      return '空いている車両がありません';
    case 'BROKER_DISCONNECTED':
      return 'MQTTブローカーにつながっていないため待っています';
    case 'REPLANNING':
      return '割り当てを決め直しています';
    case 'ASSIGN_FAILED':
      return '割り当てに失敗しました（サーバーのログを確認してください）';
  }
}

/** 自動割り当てで選んだ根拠（「（Dock-A まで約 5.0 m、電池 80%）」）。無ければ空 */
const basisText = (b: AssignBasis | null) => (b ? `（${b.startLocation} まで約 ${b.distanceM.toFixed(1)} m、電池 ${b.batteryLevel}%）` : '');

/** タスクの履歴の文 */
export function taskHistoryNote(e: TaskHistoryEvent): string {
  switch (e.kind) {
    case 'ASSIGNED':
      return `${e.source === 'auto' ? '自動割り当て' : '割り当て'}: 車両 [${e.vehicleId}] にタスクが配車されました${basisText(e.basis)}`;
    case 'CANCELLED':
      return `タスク「${e.title}」がキャンセルされました（操作: ${e.actorName}）`;
    case 'ABORTED':
      return `タスク「${e.title}」を中止しました（CANCEL_TASK, 操作: ${e.actorName}）`;
  }
}

/** 車両の記録の重さと文 */
export function vehicleLogEntry(vehicleId: string, e: VehicleLogEvent): { level: 'INFO' | 'WARN' | 'ERROR'; message: string } {
  switch (e.kind) {
    case 'TASK_ASSIGNED':
      return { level: 'INFO', message: `${vehicleId} にタスク [${e.title}] を${e.source === 'auto' ? '自動で' : ''}割り当てました${basisText(e.basis)}` };
    case 'TASK_ABORTED':
      return { level: 'WARN', message: `タスク [${e.title}] を中止しました（CANCEL_TASK, 操作: ${e.actorName}）` };
    case 'AUTO_ASSIGN_FAILED':
      return { level: 'ERROR', message: `タスク [${e.title}] の自動割り当てに失敗しました` };
  }
}
