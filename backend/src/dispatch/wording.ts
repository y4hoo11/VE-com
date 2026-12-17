// dispatch/wording.ts
// 【仮置き】運行管理の言葉の表。domain と application はコード（と値）で返し、ここで今までと同じ日本語の文にする。
// 使うのは入口（応答の文）と出口（履歴・記録に保存する文）。
// 画面の文言は frontend だけで作り、backend はコードを返す・保存する形に移す（docs/architecture.md の 11章・11.4）。
// それは応答と DB の形が変わるので別の PR にする（12.0）。そのときにこのファイルは消す
import { TASK_TITLE_MAX, type NewTaskDecision, type TaskPhase, type TaskStatus, type VehicleBlocker } from '@ve-con/domain';
import type { AutoWaitingReason } from './application/runAutoDispatch';
import type { AssignBasis, TaskContent, TaskHistoryEvent, VehicleLogEvent } from './application/ports';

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

/** 編集・状態の手動の変更・再発行を断った理由 */
export function taskRejectionText(r: { code: 'TASK_NOT_EDITABLE' | 'TASK_NOT_REISSUABLE' | 'ALREADY_REISSUED' } | { code: 'BAD_TRANSITION'; from: TaskStatus; to: TaskStatus }): string {
  switch (r.code) {
    case 'TASK_NOT_EDITABLE':
      return '配車済みのタスクは内容を編集できません';
    case 'BAD_TRANSITION':
      return `状態を ${TASK_STATUS_LABEL[r.from]} から ${TASK_STATUS_LABEL[r.to]} には変更できません`;
    case 'TASK_NOT_REISSUABLE':
      return '失敗・取り消し済みのタスクだけ再発行できます';
    case 'ALREADY_REISSUED':
      return 'このタスクはもう再発行しました';
  }
}

/** タイトルの長さが上限を超えたときの文（作るとき・内容を変えるとき。車両の表示名の文にそろえた。DISPATCH-133） */
export const TITLE_TOO_LONG_TEXT = `タイトルは1〜${TASK_TITLE_MAX}文字で入力してください`;

/** タスクを作るのを断った理由（DISPATCH-133・135・173・175。地図に無い地点は、割り当ての待ちの理由と同じ文） */
export function newTaskRejectionText(r: Extract<NewTaskDecision, { kind: 'reject' }>): string {
  switch (r.code) {
    case 'TITLE_BLANK':
      return 'タイトルを入力してください';
    case 'TITLE_TOO_LONG':
      return TITLE_TOO_LONG_TEXT;
    case 'SAME_START_AND_TARGET':
      return '出発地と目的地が同じです';
    case 'START_NOT_ON_MAP':
    case 'TARGET_NOT_ON_MAP':
      return waitingText(r);
  }
}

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
    case 'OUTSIDE_OPERATING_HOURS':
      return `稼働時間帯（${r.hours}）の外です`;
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

/** 稼働時間帯の外で、手動の割り当てを断る文（SETTINGS-105） */
export const outsideOperatingHoursText = (hours: string) => `稼働時間帯（${hours}）の外なので割り当てできません`;

/** 段階の名前（車両の phase） */
export const PHASE_LABEL: Record<TaskPhase, string> = {
  TO_START: '出発地へ移動中',
  LOADING: '荷積み中',
  TO_TARGET: '目的地へ移動中',
  UNLOADING: '荷降ろし中',
};

/** 進捗の履歴の文（段階と車両の文。どちらも無ければ null） */
const progressNote = (phase: TaskPhase | null, message: string) => [phase ? PHASE_LABEL[phase] : '', message].filter(Boolean).join('：') || null;

/** 車両の記録に出す、進捗の結果 */
function progressLabel(status: TaskStatus, phase: TaskPhase | null): string {
  if (status === 'COMPLETED') return '完了しました';
  if (status === 'FAILED') return '失敗しました';
  if (status === 'CANCELLED') return '中止されました';
  return (phase && PHASE_LABEL[phase]) || '進行中';
}

/** タスクでない移動の名前 */
const MOVE_LABEL = { GOTO: '地点へ移動', RETURN_HOME: 'ホームへ戻る' } as const;

/** タスクの状態の名前（断る文と履歴の文。画面の名前とそろえる。DISPATCH-100〜102） */
const TASK_STATUS_LABEL: Record<TaskStatus, string> = {
  PENDING: '割り当て待ち',
  ASSIGNED: '割り当て済み',
  IN_PROGRESS: '実行中',
  COMPLETED: '完了',
  FAILED: '失敗',
  CANCELLED: '取り消し済み',
};

/** タスクの内容の項目の名前（内容を変えたときの履歴の文。DISPATCH-110） */
const TASK_FIELD_LABEL: Record<keyof TaskContent, string> = {
  title: 'タイトル',
  priority: '優先度',
  startLocation: '出発地',
  targetLocation: '目的地',
  scheduledAt: '予定日時',
  autoAssign: '自動割り当ての対象',
};

/** タスクの履歴の文（無ければ null） */
export function taskHistoryNote(e: TaskHistoryEvent): string | null {
  switch (e.kind) {
    case 'ASSIGNED':
      return `${e.source === 'auto' ? '自動割り当て' : '割り当て'}: 車両 [${e.vehicleId}] にタスクが配車されました${basisText(e.basis)}`;
    case 'CANCELLED':
      return `タスク「${e.title}」がキャンセルされました（操作: ${e.actorName}）`;
    case 'ABORTED':
      return `タスク「${e.title}」を中止しました（CANCEL_TASK, 操作: ${e.actorName}）`;
    case 'CREATED':
      return `タスクを作りました（操作: ${e.actorName}）`;
    case 'REISSUED':
      return `タスク「${e.sourceTitle}」から再発行しました（操作: ${e.actorName}）`;
    case 'STATUS_CHANGED':
      return `状態を ${TASK_STATUS_LABEL[e.from]} → ${TASK_STATUS_LABEL[e.to]} に変えました（操作: ${e.actorName}）`;
    case 'EDITED':
      return `タスクの内容を変えました：${e.fields.map((f) => TASK_FIELD_LABEL[f]).join('・')}（操作: ${e.actorName}）`;
    case 'PROGRESS':
      return progressNote(e.phase, e.message);
    case 'ACK_TIMEOUT':
      return `車両 ${e.vehicleId} の受け取りが確かめられないため、割り当て待ちに戻しました`;
    case 'COMPLETED_AFTER_CANCEL':
      return `取り消したあとに、車両 ${e.vehicleId} から完了の知らせが届きました`;
  }
}

/** 車両の記録の重さと文 */
export function vehicleLogEntry(vehicleId: string, e: VehicleLogEvent): { level: 'INFO' | 'WARN' | 'ERROR'; message: string; details?: Record<string, unknown> } {
  switch (e.kind) {
    case 'TASK_ASSIGNED':
      return { level: 'INFO', message: `${vehicleId} にタスク [${e.title}] を${e.source === 'auto' ? '自動で' : ''}割り当てました${basisText(e.basis)}` };
    case 'TASK_ABORTED':
      return { level: 'WARN', message: `タスク [${e.title}] を中止しました（CANCEL_TASK, 操作: ${e.actorName}）` };
    case 'AUTO_ASSIGN_FAILED':
      return { level: 'ERROR', message: `タスク [${e.title}] の自動割り当てに失敗しました` };
    case 'TASK_PROGRESS':
      return {
        level: e.status === 'FAILED' ? 'ERROR' : 'INFO',
        message: `タスク「${e.title}」: ${progressLabel(e.status, e.phase)}${e.message ? `（${e.message}）` : ''}`,
      };
    case 'MOVE_FINISHED': {
      // 車両が付けてくる文は、記録の文に入れず技術の詳細に入れる（REMOTE-008・056。管理者にだけ見せる）
      const details = e.message ? { vehicleMessage: e.message } : undefined;
      return e.result === 'FAILED'
        ? { level: 'ERROR', message: `${MOVE_LABEL[e.command]}（${e.goal || '行き先不明'}）に失敗しました`, details }
        : { level: 'INFO', message: `${MOVE_LABEL[e.command]}（${e.goal}）が完了しました`, details };
    }
    case 'TASK_ACKNOWLEDGED':
      return { level: 'INFO', message: `車両 ${vehicleId} がタスク [${e.title}] を受け取りました` };
    case 'TASK_ACK_TIMEOUT':
      return { level: 'WARN', message: `タスク [${e.title}] の受け取りが確かめられないため、割り当て待ちに戻しました` };
    case 'TASK_PROGRESS_AFTER_RETURN':
      return { level: 'ERROR', message: `車両 ${vehicleId} が、割り当て待ちに戻したタスク [${e.title}] を進めています` };
    case 'TASK_ABORT_ACKNOWLEDGED':
      return { level: 'INFO', message: `車両 ${vehicleId} がタスク [${e.title}] の中止を受け取りました` };
    case 'TASK_ABORT_NOT_ACKNOWLEDGED':
      return { level: 'WARN', message: `タスク [${e.title}] の中止が、車両 ${vehicleId} に届いていません` };
    case 'TASK_PROGRESS_AFTER_ABORT':
      return { level: 'ERROR', message: `車両 ${vehicleId} が、取り消したタスク [${e.title}] を進めています` };
    case 'TASK_PROGRESS_AFTER_FINISH':
      return { level: 'ERROR', message: `車両 ${vehicleId} が、終えたタスク [${e.title}] を進めています` };
  }
}
