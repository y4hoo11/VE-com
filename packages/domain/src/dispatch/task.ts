// dispatch/task.ts
// タスクの状態と、状態で決まるルール（spec/dispatch/ の状態遷移表）。何にも依存しない
// 状態の名前は Prisma の enum TaskStatus と同じ文字列（backend の dispatch/outbound/statusTypes.test.ts で一致を確かめる。docs/architecture.md の 12.2）

export const TaskStatus = {
  PENDING: 'PENDING', // 割り当て待ち
  ASSIGNED: 'ASSIGNED', // 割り当て済み
  IN_PROGRESS: 'IN_PROGRESS', // 実行中
  COMPLETED: 'COMPLETED', // 完了
  CANCELLED: 'CANCELLED', // 取り消し済み
  FAILED: 'FAILED', // 失敗
} as const;
export type TaskStatus = (typeof TaskStatus)[keyof typeof TaskStatus];

/** 車両が受け持っている（割り当て済み・実行中）状態。この状態のタスクを持つ車両は「ほかのタスクの担当中」 */
export const ACTIVE_TASK_STATUSES: readonly TaskStatus[] = [TaskStatus.ASSIGNED, TaskStatus.IN_PROGRESS];

/** 終わった状態（完了・失敗・取り消し済み）。ここからは動かない */
export const FINISHED_TASK_STATUSES: readonly TaskStatus[] = [TaskStatus.COMPLETED, TaskStatus.FAILED, TaskStatus.CANCELLED];

export const isActiveTask = (status: TaskStatus): boolean => ACTIVE_TASK_STATUSES.includes(status);
export const isFinishedTask = (status: TaskStatus): boolean => FINISHED_TASK_STATUSES.includes(status);

/**
 * 取り消しの判断（spec/dispatch/cancel-task.feature の DISPATCH-030〜033）
 *   - 割り当て待ち … 取り消す（cancel。車両には何も送らない）
 *   - 割り当て済み・実行中 … 中止する（abort。車両に中止の命令を送る）
 *   - 終わったもの … 断る（理由はコードで返す）
 * 取り消す・中止するときは、どちらもタスクは取り消し済み（CANCELLED）に移る
 */
export type CancelDecision =
  | { kind: 'cancel'; to: typeof TaskStatus.CANCELLED }
  | { kind: 'abort'; to: typeof TaskStatus.CANCELLED }
  | { kind: 'reject'; code: 'TASK_ALREADY_FINISHED' };

export function decideCancel(status: TaskStatus): CancelDecision {
  if (isFinishedTask(status)) return { kind: 'reject', code: 'TASK_ALREADY_FINISHED' };
  if (isActiveTask(status)) return { kind: 'abort', to: TaskStatus.CANCELLED };
  return { kind: 'cancel', to: TaskStatus.CANCELLED };
}
