// dispatch/application/reissueTask.ts
// 再発行（POST /api/tasks/:id/reissue。spec/dispatch/reissue-task.feature の DISPATCH-120〜125）。
// 失敗・取り消し済みのタスクと同じ中身の新しいタスクを、割り当て待ちで作る。元のタスクは変えない（判断は domain の decideReissue）。
// 同じタスクからの再発行は1回だけ。2人がほぼ同時に再発行して、両方が「まだ再発行していない」を通り抜けても、
// DB の一意の制約で後のほうが断られる（出口が AlreadyReissuedError にする）。元のタスクはロックしない
import { TaskStatus, decideReissue } from '@ve-con/domain';
import type { DispatchEvent } from './events';
import { AlreadyReissuedError, type DispatchReader, type DispatchUnitOfWork, type TaskRecord } from './ports';

export interface ReissueTaskInput {
  taskId: string;
  /** 操作した人（作成者と履歴に残す） */
  actor: { id: string; username: string } | null;
}

export type ReissueTaskResult =
  | { kind: 'not_found' }
  | { kind: 'rejected'; code: 'TASK_NOT_REISSUABLE' | 'ALREADY_REISSUED' }
  | { kind: 'done'; task: TaskRecord; events: DispatchEvent[] };

export type ReissueTask = (input: ReissueTaskInput) => Promise<ReissueTaskResult>;

export function makeReissueTask({ uow, reader }: { uow: DispatchUnitOfWork; reader: DispatchReader }): ReissueTask {
  return async ({ taskId, actor }) => {
    const source = await reader.findTask(taskId);
    if (!source) return { kind: 'not_found' };
    const decision = decideReissue(source.status, await reader.isReissued(source.id));
    if (decision.kind === 'reject') return { kind: 'rejected', code: decision.code };

    let task: TaskRecord;
    try {
      task = await uow.run(async ({ tasks, histories }) => {
        const created = await tasks.create({
          title: source.title,
          status: TaskStatus.PENDING,
          startLocation: source.startLocation,
          targetLocation: source.targetLocation,
          priority: source.priority,
          scheduledAt: source.scheduledAt,
          autoAssign: source.autoAssign,
          createdByUserId: actor?.id ?? null,
          reissuedFromTaskId: source.id,
        });
        await histories.add(created.id, TaskStatus.PENDING, { kind: 'REISSUED', sourceTitle: source.title, actorName: actor?.username ?? '不明' });
        return created;
      });
    } catch (e) {
      if (e instanceof AlreadyReissuedError) return { kind: 'rejected', code: 'ALREADY_REISSUED' };
      throw e;
    }
    return { kind: 'done', task, events: [{ type: 'TasksChanged' }, { type: 'TaskReissued', taskId: task.id, sourceTaskId: source.id }] };
  };
}
