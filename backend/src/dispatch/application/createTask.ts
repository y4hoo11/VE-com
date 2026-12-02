// dispatch/application/createTask.ts
// タスクの作成（POST /api/tasks）。割り当て待ちで作り、履歴を残す（同じトランザクション）。
// 作成者は、いるユーザーのときだけ記録する（いない ID だと外部キーの違反になるため）
import { TaskStatus, normalizePriority } from '@ve-con/domain';
import type { DispatchEvent } from './events';
import type { DispatchReader, DispatchUnitOfWork, TaskRecord } from './ports';

export interface CreateTaskInput {
  title: string;
  startLocation: string | null;
  targetLocation: string | null;
  /** 優先度（丸める前。数でなければ既定） */
  priority: number;
  scheduledAt: Date | null;
  /** 自動割り当ての対象か（無ければ対象） */
  autoAssign?: boolean;
  /** 作成者として記録したいユーザー（いなければ記録しない） */
  userId?: string;
}

export type CreateTask = (input: CreateTaskInput) => Promise<{ task: TaskRecord; events: DispatchEvent[] }>;

export function makeCreateTask({ uow, reader }: { uow: DispatchUnitOfWork; reader: DispatchReader }): CreateTask {
  return async (input) => {
    const userId = input.userId && (await reader.userExists(input.userId)) ? input.userId : null;
    const task = await uow.run(async ({ tasks, histories }) => {
      const created = await tasks.create({
        title: input.title,
        status: TaskStatus.PENDING,
        startLocation: input.startLocation,
        targetLocation: input.targetLocation,
        priority: normalizePriority(input.priority),
        scheduledAt: input.scheduledAt,
        autoAssign: input.autoAssign ?? true,
        createdByUserId: userId,
      });
      await histories.add(created.id, TaskStatus.PENDING, { kind: 'CREATED', userId });
      return created;
    });
    return { task, events: [{ type: 'TasksChanged' }, { type: 'TaskCreated', taskId: task.id }] };
  };
}
