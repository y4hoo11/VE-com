// dispatch/application/createTask.ts
// タスクの作成（POST /api/tasks）。割り当て待ちで作り、履歴を残す（同じトランザクション）。
// タイトルと地点は、作る前に確かめる（判断は domain の decideNewTask。DISPATCH-135・173・175）。
// 作成者は、いるユーザーのときだけ記録する（いない ID だと外部キーの違反になるため）
import { TaskStatus, decideNewTask, normalizePriority, type NewTaskDecision } from '@ve-con/domain';
import type { DispatchEvent } from './events';
import type { DispatchReader, DispatchSettings, DispatchUnitOfWork, TaskRecord, Waypoints } from './ports';

export interface CreateTaskInput {
  title: string;
  startLocation: string | null;
  targetLocation: string | null;
  /** 優先度（丸める前。数でなければ既定） */
  priority: number;
  scheduledAt: Date | null;
  /** 自動割り当ての対象か（無ければ対象） */
  autoAssign?: boolean;
  /** 作成者として記録するユーザー（ログインしている人。いなければ記録しない） */
  userId?: string;
  /** 作った人の名前（履歴に「（操作: 名前）」で残す。無ければ「不明」。DISPATCH-130） */
  actorName?: string;
}

export type CreateTaskResult = Extract<NewTaskDecision, { kind: 'reject' }> | { kind: 'done'; task: TaskRecord; events: DispatchEvent[] };

export type CreateTask = (input: CreateTaskInput) => Promise<CreateTaskResult>;

export function makeCreateTask({
  uow,
  reader,
  settings,
  waypoints,
}: {
  uow: DispatchUnitOfWork;
  reader: DispatchReader;
  settings: Pick<DispatchSettings, 'activeMapId'>;
  waypoints: Waypoints;
}): CreateTask {
  return async (input) => {
    const mapId = await settings.activeMapId();
    const decision = decideNewTask(input, { mapId, has: (name) => waypoints.find(mapId, name) !== null });
    if (decision.kind === 'reject') return decision;

    const userId = input.userId && (await reader.userExists(input.userId)) ? input.userId : null;
    const task = await uow.run(async ({ tasks, histories }) => {
      const created = await tasks.create({
        title: decision.title,
        status: TaskStatus.PENDING,
        startLocation: input.startLocation,
        targetLocation: input.targetLocation,
        priority: normalizePriority(input.priority),
        scheduledAt: input.scheduledAt,
        autoAssign: input.autoAssign ?? true,
        createdByUserId: userId,
      });
      await histories.add(created.id, TaskStatus.PENDING, { kind: 'CREATED', actorName: input.actorName || '不明' });
      return created;
    });
    return { kind: 'done', task, events: [{ type: 'TasksChanged' }, { type: 'TaskCreated', taskId: task.id }] };
  };
}
