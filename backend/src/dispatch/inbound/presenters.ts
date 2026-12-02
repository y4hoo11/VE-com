// dispatch/inbound/presenters.ts
// 出し方の関数（presenter）：ユースケースの結果から、HTTP の応答（番号と本文）を作る。純粋な関数（docs/architecture.md の 11.3）。
// 応答の形と文は今までと同じ（文は dispatch/wording.ts。コードで返す形への移行は別の PR）
import type { CancelTaskResult } from '../application/cancelTask';
import type { AutoWaitingReason } from '../application/runAutoDispatch';
import { waitingText } from '../wording';

export interface HttpResponse {
  status: number;
  body: unknown;
}

export const TASK_NOT_FOUND = 'タスクが見つかりません';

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
