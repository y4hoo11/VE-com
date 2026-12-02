// dispatch/application/taskQueries.ts
// タスクを読むだけのもの：一覧（GET /api/tasks）と1件（GET /api/tasks/:id）。書き込みもロックもしない
import { FINISHED_TASK_STATUSES, OPEN_TASK_STATUSES, TaskStatus } from '@ve-con/domain';
import type { DispatchReader, TaskDetail, TaskListQuery, TaskView } from './ports';

/** 完了の一覧は件数が増え続けるので、新しいものからこの件数まで */
export const DONE_LIST_LIMIT = 100;

export interface ListTasksInput {
  /** active … 進行中（割り当て待ち・割り当て済み・実行中）だけ。done … 終わったもの（完了・失敗・取り消し済み）だけ、終わった日時の新しい順 */
  view?: string;
  /** view が無いとき、取り消し済みも入れるか（既定は入れない） */
  includeCancelled: boolean;
}

/** 一覧の絞り込みと並び */
export function taskListQuery({ view, includeCancelled }: ListTasksInput): TaskListQuery {
  if (view === 'active') return { statuses: OPEN_TASK_STATUSES, order: 'newest' };
  if (view === 'done') return { statuses: FINISHED_TASK_STATUSES, order: 'recentlyFinished', limit: DONE_LIST_LIMIT };
  return includeCancelled ? { order: 'newest' } : { excludeStatus: TaskStatus.CANCELLED, order: 'newest' };
}

export function makeTaskQueries(reader: DispatchReader) {
  return {
    list: (input: ListTasksInput): Promise<TaskView[]> => reader.listTasks(taskListQuery(input)),
    detail: (taskId: string): Promise<TaskDetail | null> => reader.taskDetail(taskId),
  };
}

export type TaskQueries = ReturnType<typeof makeTaskQueries>;
