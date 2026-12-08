// dispatch/inbound/cancelTaskHandler.ts
// DELETE /api/tasks/:id（タスクの取り消し）のハンドラー。受け取る → ユースケースを呼ぶ → イベントを送る → 出し方の関数で応答を作る。判断は持たない
import type { Request, Response } from 'express';
import type { CancelTask } from '../application/cancelTask';
import type { DispatchEventPublisher } from '../application/events';
import { getStringParam } from '../../shared/httpParams';
import { presentCancelTask } from './presenters';
import { loggerFor, httpFailure } from '../../shared/outbound/logging';

const log = loggerFor('dispatch');

export function makeCancelTaskHandler(deps: { cancelTask: CancelTask; events: DispatchEventPublisher }) {
  return async (req: Request, res: Response) => {
    try {
      const taskId = getStringParam(req.params.id);
      if (!taskId) return res.status(400).json({ error: 'タスクIDは必須です' });
      // 操作した人の名前（履歴と記録に残す）。ログインしていれば、その人の名前
      const userId = req.user?.id || getStringParam(req.body?.userId) || getStringParam(req.query?.userId);
      const actorName = req.user?.username || userId || '不明';

      const result = await deps.cancelTask({ taskId, actorName });
      if (result.kind === 'done') deps.events.publish(result.events);
      const { status, body } = presentCancelTask(result);
      res.status(status).json(body);
    } catch (error) {
      log.error(httpFailure('タスクの取り消しが失敗した', error, req));
      // 内部エラーの詳細はクライアントに返さない
      res.status(500).json({ error: 'タスクの削除に失敗しました' });
    }
  };
}
