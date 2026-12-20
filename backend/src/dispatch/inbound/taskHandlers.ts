// dispatch/inbound/taskHandlers.ts
// タスクの HTTP のハンドラー：一覧・1件・作成・手動の割り当て・編集（状態の手動の変更も）・再発行。
// 受け取る（HTTP の値を読んで形を確かめる）→ ユースケースを呼ぶ → イベントを送る → 出し方の関数で応答を作る。判断は持たない
// （取り消しは cancelTaskHandler.ts、自動割り当ては autoDispatchHandlers.ts）
import type { Request, Response } from 'express';
import { DEFAULT_PRIORITY, TaskStatus, isTaskTitleTooLong } from '@ve-con/domain';
import type { AssignTaskManually } from '../application/assignTaskManually';
import type { CreateTask } from '../application/createTask';
import type { DispatchEventPublisher } from '../application/events';
import type { TaskContent } from '../application/ports';
import type { ReissueTask } from '../application/reissueTask';
import type { TaskQueries } from '../application/taskQueries';
import type { UpdateTask } from '../application/updateTask';
import { getStringParam } from '../../shared/httpParams';
import { TASK_NOT_FOUND, presentAssignTaskManually, presentCreateTask, presentReissueTask, presentTaskList, presentUpdateTask, type HttpResponse } from './presenters';
import { log } from '../log';
import { TITLE_TOO_LONG_TEXT } from '../wording';
import { httpFailure } from '../../shared/outbound/logEntries';

export interface TaskHandlersDeps {
  queries: TaskQueries;
  createTask: CreateTask;
  assignTaskManually: AssignTaskManually;
  updateTask: UpdateTask;
  reissueTask: ReissueTask;
  events: DispatchEventPublisher;
  /** タスク一覧の autoDispatchNote（自動割り当てがまだ割り当てていない理由。無ければ null） */
  autoDispatchNote: (taskId: string) => string | null;
}

/** 優先度の値を数にする（丸めるのは domain。数でなければ NaN） */
const parsePriority = (value: unknown): number => (typeof value === 'number' ? value : parseInt(getStringParam(value) || String(DEFAULT_PRIORITY), 10));

const isTaskStatus = (s: string): s is TaskStatus => (Object.values(TaskStatus) as string[]).includes(s);

// 断る文に技術の言葉（項目の名前）を入れない（DISPATCH-132）
const TITLE_BLANK = 'タイトルを入力してください';
const SCHEDULED_AT_INVALID = '予定日時を日時の形で入力してください';
const AUTO_ASSIGN_INVALID = '自動割り当ての対象かどうかの値が正しくありません';
const TASK_ID_REQUIRED = 'タスクIDは必須です';

const send = (res: Response, { status, body }: HttpResponse) => res.status(status).json(body);

export function makeTaskHandlers(deps: TaskHandlersDeps) {
  return {
    /** GET /api/tasks */
    list: async (req: Request, res: Response) => {
      try {
        // 既定ではキャンセル済み(論理削除)を除外する。履歴用途は ?includeCancelled=true。?view=active・?view=done（taskQueries.ts）
        const tasks = await deps.queries.list({ view: getStringParam(req.query.view), includeCancelled: getStringParam(req.query.includeCancelled) === 'true' });
        res.json(presentTaskList(tasks, deps.autoDispatchNote));
      } catch (error) {
        log.error(httpFailure('タスクの一覧の取得が失敗した', error, req));
        res.status(500).json({ error: 'タスク一覧の取得に失敗しました' });
      }
    },

    /** GET /api/tasks/:id。タスク1件と、その状態の変化の履歴（古い順） */
    detail: async (req: Request, res: Response) => {
      try {
        const taskId = getStringParam(req.params.id);
        if (!taskId) return res.status(400).json({ error: TASK_ID_REQUIRED });
        const task = await deps.queries.detail(taskId);
        if (!task) return res.status(404).json({ error: TASK_NOT_FOUND });
        res.json(task);
      } catch (error) {
        log.error(httpFailure('タスクの取得が失敗した', error, req));
        res.status(500).json({ error: 'タスクの取得に失敗しました' });
      }
    },

    /** POST /api/tasks */
    create: async (req: Request, res: Response) => {
      try {
        const { title, name, startLocation, targetLocation, priority, scheduledAt, autoAssign } = req.body ?? {};
        const taskTitle = getStringParam(title) || getStringParam(name);
        // 空白だけのとき（DISPATCH-173。domain の decideNewTask が断る）と同じ文（DISPATCH-132）
        if (!taskTitle) return res.status(400).json({ error: TITLE_BLANK });
        const parsedScheduledAt = scheduledAt ? new Date(String(scheduledAt)) : null;
        // 形式がおかしい予定日時を黙って「無し」にすると、自動割り当てですぐ走り出してしまうので断る
        if (parsedScheduledAt && Number.isNaN(parsedScheduledAt.getTime())) return res.status(400).json({ error: SCHEDULED_AT_INVALID });
        if (autoAssign !== undefined && typeof autoAssign !== 'boolean') return res.status(400).json({ error: AUTO_ASSIGN_INVALID });

        const result = await deps.createTask({
          title: taskTitle,
          startLocation: getStringParam(startLocation) ?? null,
          targetLocation: getStringParam(targetLocation) ?? null,
          priority: parsePriority(priority),
          scheduledAt: parsedScheduledAt,
          autoAssign,
          // 作った人はログインしている人だけ（作った人を指定する項目は無い。DISPATCH-137）
          userId: req.user?.id,
          actorName: req.user?.username,
        });
        if (result.kind === 'done') deps.events.publish(result.events);
        send(res, presentCreateTask(result));
      } catch (error) {
        log.error(httpFailure('タスクの作成が失敗した', error, req));
        res.status(500).json({ error: 'タスクの作成に失敗しました' });
      }
    },

    /** POST /api/tasks/assign（手動の割り当て） */
    assign: async (req: Request, res: Response) => {
      try {
        const { taskId, vehicleId } = req.body ?? {};
        const tId = getStringParam(taskId);
        const vId = getStringParam(vehicleId);
        if (!tId || !vId) return res.status(400).json({ error: 'taskId と vehicleId は必須です' });

        const result = await deps.assignTaskManually({ taskId: tId, vehicleId: vId });
        if (result.kind === 'done') deps.events.publish(result.events);
        send(res, presentAssignTaskManually(result));
      } catch (error) {
        log.error(httpFailure('タスクの割り当てが失敗した', error, req));
        res.status(500).json({ error: '配車処理に失敗しました' });
      }
    },

    /** PATCH /api/tasks/:id（内容の編集と、状態の手動の変更） */
    update: async (req: Request, res: Response) => {
      try {
        const taskId = getStringParam(req.params.id);
        if (!taskId) return res.status(400).json({ error: TASK_ID_REQUIRED });
        const { title, priority, startLocation, targetLocation, scheduledAt, status, autoAssign } = req.body ?? {};

        // 内容の変更項目（指定されたものだけ更新する。並びは履歴に残す順）
        const content: TaskContent = {};
        if (title !== undefined) {
          const t = getStringParam(title)?.trim();
          if (!t) return res.status(400).json({ error: 'タイトルを空にはできません' });
          // 作るときと同じ上限（DISPATCH-133）
          if (isTaskTitleTooLong(t)) return res.status(400).json({ error: TITLE_TOO_LONG_TEXT });
          content.title = t;
        }
        if (priority !== undefined) content.priority = parsePriority(priority);
        if (startLocation !== undefined) content.startLocation = getStringParam(startLocation) ?? null;
        if (targetLocation !== undefined) content.targetLocation = getStringParam(targetLocation) ?? null;
        if (scheduledAt !== undefined) {
          if (scheduledAt === null || scheduledAt === '') {
            content.scheduledAt = null;
          } else {
            const d = new Date(String(scheduledAt));
            if (Number.isNaN(d.getTime())) return res.status(400).json({ error: SCHEDULED_AT_INVALID });
            content.scheduledAt = d;
          }
        }
        if (autoAssign !== undefined) {
          if (typeof autoAssign !== 'boolean') return res.status(400).json({ error: AUTO_ASSIGN_INVALID });
          content.autoAssign = autoAssign;
        }

        let nextStatus: TaskStatus | undefined;
        if (status !== undefined) {
          const s = getStringParam(status);
          if (!s || !isTaskStatus(s)) return res.status(400).json({ error: '不正なステータスです' });
          nextStatus = s;
        }
        if (Object.keys(content).length === 0 && !nextStatus) return res.status(400).json({ error: '更新する項目がありません' });

        // 操作した人の名前（履歴に残す。DISPATCH-101・110）。この API はログインが要るので、ログインしている人の名前
        const actorName = req.user?.username || '不明';
        const result = await deps.updateTask({ taskId, content, nextStatus, actorName });
        if (result.kind === 'done') deps.events.publish(result.events);
        send(res, presentUpdateTask(result));
      } catch (error) {
        log.error(httpFailure('タスクの更新が失敗した', error, req));
        res.status(500).json({ error: 'タスクの更新に失敗しました' });
      }
    },

    /** POST /api/tasks/:id/reissue */
    reissue: async (req: Request, res: Response) => {
      try {
        const taskId = getStringParam(req.params.id);
        if (!taskId) return res.status(400).json({ error: TASK_ID_REQUIRED });
        const result = await deps.reissueTask({ taskId, actor: req.user ? { id: req.user.id, username: req.user.username } : null });
        if (result.kind === 'done') deps.events.publish(result.events);
        send(res, presentReissueTask(result));
      } catch (error) {
        log.error(httpFailure('タスクの再発行が失敗した', error, req));
        res.status(500).json({ error: 'タスクの再発行に失敗しました' });
      }
    },
  };
}
