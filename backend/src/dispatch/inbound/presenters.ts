// dispatch/inbound/presenters.ts
// 出し方の関数（presenter）：ユースケースの結果から、HTTP の応答（番号と本文）を作る。純粋な関数（docs/architecture.md の 11.3）。
// 応答の形と文は今までと同じ（文は dispatch/wording.ts。コードで返す形への移行は別の PR）
import type { AssignConflict } from '../application/assignTask';
import type { AssignTaskManuallyResult } from '../application/assignTaskManually';
import type { CancelTaskResult } from '../application/cancelTask';
import type { CreateTaskResult } from '../application/createTask';
import type { ReissueTaskResult } from '../application/reissueTask';
import type { AutoWaitingReason } from '../application/runAutoDispatch';
import type { TaskView } from '../application/ports';
import type { UpdateTaskResult } from '../application/updateTask';
import { cannotAssignText, newTaskRejectionText, outsideOperatingHoursText, taskRejectionText, waitingText } from '../wording';

export interface HttpResponse {
  status: number;
  body: unknown;
}

export const TASK_NOT_FOUND = 'タスクが見つかりません';
const VEHICLE_NOT_FOUND = '車両が見つかりません';
const TASK_NOT_PENDING = 'このタスクは割り当て待ちではありません';

/** DELETE /api/tasks/:id の応答 */
export function presentCancelTask(result: CancelTaskResult): HttpResponse {
  switch (result.kind) {
    case 'not_found':
      return { status: 404, body: { error: TASK_NOT_FOUND } };
    case 'rejected':
      return { status: 409, body: { error: '既に完了・失敗・キャンセル済みのタスクです' } };
    case 'done': {
      const warning = result.commandedVehicleId && !result.connected ? '車両との通信網につながっていないため、中止の命令がまだ車両に届いていません' : undefined;
      return {
        status: 200,
        body: {
          message: result.commandedVehicleId ? 'タスクを中止しました' : 'タスクをキャンセル（削除）しました',
          ...(warning ? { warning } : {}),
        },
      };
    }
  }
}

/** 自動割り当ての今の状態（GET /api/dispatch/auto。POST /api/dispatch/auto/run の応答にも入る） */
export function presentAutoDispatchStatus(s: { enabled: boolean; intervalMs: number; lastRunAt: Date | null; waiting: ReadonlyMap<string, AutoWaitingReason> }) {
  return {
    enabled: s.enabled,
    intervalMs: s.intervalMs,
    lastRunAt: s.lastRunAt?.toISOString() ?? null,
    waiting: Object.fromEntries([...s.waiting].map(([taskId, reason]) => [taskId, waitingText(reason)])),
  };
}

/** タスク一覧の autoDispatchNote（自動割り当てがまだ割り当てていない理由。無ければ null） */
export const presentAutoDispatchNote = (reason: AutoWaitingReason | null): string | null => (reason ? waitingText(reason) : null);

/** GET /api/tasks の本文。割り当て待ちのタスクには、自動割り当てがまだ割り当てていない理由を付ける（無ければ null） */
export function presentTaskList(tasks: TaskView[], noteFor: (taskId: string) => string | null) {
  return tasks.map((t) => ({ ...t, autoDispatchNote: t.status === 'PENDING' ? noteFor(t.id) : null }));
}

/** POST /api/tasks/assign の応答 */
export function presentAssignTaskManually(result: AssignTaskManuallyResult): HttpResponse {
  switch (result.kind) {
    case 'task_not_found':
      return { status: 404, body: { error: TASK_NOT_FOUND } };
    case 'vehicle_not_found':
      return { status: 404, body: { error: VEHICLE_NOT_FOUND } };
    case 'task_not_pending':
      return { status: 409, body: { error: TASK_NOT_PENDING } };
    case 'outside_operating_hours':
      return { status: 409, body: { error: outsideOperatingHoursText(result.hours) } };
    case 'blocked':
      return { status: 409, body: { error: cannotAssignText(result.blocker) } };
    case 'conflict':
      return { status: 409, body: { error: assignConflictText(result.conflict) } };
    case 'done':
      return { status: 200, body: result.task };
  }
}

// 確かめたあとに、別の割り当て・中止が先に通ったとき
function assignConflictText(c: AssignConflict): string {
  if (c.code === 'VEHICLE_NOT_FOUND') return VEHICLE_NOT_FOUND;
  if (c.code === 'TASK_NOT_PENDING') return TASK_NOT_PENDING;
  return cannotAssignText(c.blocker);
}

/** PATCH /api/tasks/:id の応答 */
export function presentUpdateTask(result: UpdateTaskResult): HttpResponse {
  switch (result.kind) {
    case 'not_found':
      return { status: 404, body: { error: TASK_NOT_FOUND } };
    case 'rejected':
      return result.code === 'BAD_TRANSITION'
        ? { status: 409, body: { error: taskRejectionText(result), code: 'BAD_TRANSITION', from: result.from, to: result.to } }
        : { status: 409, body: { error: taskRejectionText(result) } };
    case 'done':
      return { status: 200, body: result.task };
  }
}

/** POST /api/tasks の応答 */
export function presentCreateTask(result: CreateTaskResult): HttpResponse {
  if (result.kind === 'done') return { status: 201, body: result.task };
  return { status: 400, body: { error: newTaskRejectionText(result) } };
}

/** POST /api/tasks/:id/reissue の応答 */
export function presentReissueTask(result: ReissueTaskResult): HttpResponse {
  switch (result.kind) {
    case 'not_found':
      return { status: 404, body: { error: TASK_NOT_FOUND } };
    case 'rejected':
      return { status: 409, body: { error: taskRejectionText(result) } };
    case 'done':
      return { status: 201, body: result.task };
  }
}
