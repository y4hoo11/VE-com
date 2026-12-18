// dispatch/lifecycle.ts
// タスクの作成・編集・状態の手動の変更・再発行・車両からの進捗のルール（spec/dispatch/task-lifecycle.feature・reissue-task.feature）。何にも依存しない。
// 理由はコード（と、文に入れる値）で返す。画面の文言は返さない（今は backend の dispatch/wording.ts・inbound/presenters.ts が文にする）
import { TaskStatus, isFinishedTask } from './task.js';

// ---- 優先度 ----

/** 優先度の既定（送られてこない・数でないとき） */
export const DEFAULT_PRIORITY = 3;

/** 優先度は 1（低）〜 5（高）の整数に丸める。数でなければ既定 */
export function normalizePriority(value: number): number {
  if (Number.isNaN(value)) return DEFAULT_PRIORITY;
  return Math.min(5, Math.max(1, Math.trunc(value)));
}

// ---- 一覧の絞り込み ----

/** 進行中（割り当て待ち・割り当て済み・実行中）。タスク一覧の「進行中」 */
export const OPEN_TASK_STATUSES: readonly TaskStatus[] = [TaskStatus.PENDING, TaskStatus.ASSIGNED, TaskStatus.IN_PROGRESS];

// ---- 状態が変わったときに入れる日時 ----

/**
 * to に移るときに入れる日時。実行中に移り、まだ始めた日時が無ければ始めた日時、終わった状態に移るなら終わった日時を now にする
 * （手動の変更と、車両からの進捗の両方で使う）
 */
export function statusStamps(task: { startedAt: Date | null }, to: TaskStatus, now: Date): { startedAt?: Date; completedAt?: Date } {
  return {
    ...(to === TaskStatus.IN_PROGRESS && !task.startedAt ? { startedAt: now } : {}),
    ...(isFinishedTask(to) ? { completedAt: now } : {}),
  };
}

// ---- 状態の手動の変更・内容の編集（DISPATCH-100〜104・110・111）----

/**
 * 手で変えてよい状態の遷移。
 * 割り当て待ち → 割り当て済みは割り当て（POST /api/tasks/assign）、→ 取り消し済みは取り消し（DELETE）で行うので、ここでは扱わない
 */
export const MANUAL_STATUS_TRANSITIONS: Readonly<Partial<Record<TaskStatus, readonly TaskStatus[]>>> = {
  [TaskStatus.ASSIGNED]: [TaskStatus.IN_PROGRESS, TaskStatus.FAILED],
  [TaskStatus.IN_PROGRESS]: [TaskStatus.COMPLETED, TaskStatus.FAILED],
};

/** 内容（タイトル・優先度・出発地・目的地・予定日時・自動割り当ての対象）を編集できるのは、まだ車両に渡していない割り当て待ちのときだけ */
export const isEditableTask = (status: TaskStatus): boolean => status === TaskStatus.PENDING;

export type TaskEditDecision =
  /** statusTo … 状態を変えるなら移る先（今と同じ状態を指定したときは変えないので null） */
  | { kind: 'accept'; statusTo: TaskStatus | null }
  | { kind: 'reject'; code: 'TASK_NOT_EDITABLE' }
  | { kind: 'reject'; code: 'BAD_TRANSITION'; from: TaskStatus; to: TaskStatus };

/**
 * 編集・状態の手動の変更をしてよいか。内容の編集の判断を、状態の遷移の判断より先にする
 *   - contentChange … 内容を変えるか
 *   - nextStatus … 指定された状態（無ければ undefined）
 */
export function decideTaskEdit(current: TaskStatus, change: { contentChange: boolean; nextStatus?: TaskStatus }): TaskEditDecision {
  if (change.contentChange && !isEditableTask(current)) return { kind: 'reject', code: 'TASK_NOT_EDITABLE' };
  const to = change.nextStatus;
  if (to === undefined || to === current) return { kind: 'accept', statusTo: null };
  if (!(MANUAL_STATUS_TRANSITIONS[current] ?? []).includes(to)) return { kind: 'reject', code: 'BAD_TRANSITION', from: current, to };
  return { kind: 'accept', statusTo: to };
}

// ---- 作成（DISPATCH-133・135・173・175）----

/** タスクのタイトルの長さの上限（前後の空白を取ったあとの文字数。車両の表示名と同じ。DISPATCH-133） */
export const TASK_TITLE_MAX = 50;

/** タイトルの長さが上限を超えているか（前後の空白を取ってから数える。DISPATCH-133） */
export const isTaskTitleTooLong = (title: string): boolean => [...title.trim()].length > TASK_TITLE_MAX;

export type NewTaskDecision =
  | { kind: 'accept'; title: string }
  | { kind: 'reject'; code: 'TITLE_BLANK' | 'TITLE_TOO_LONG' | 'SAME_START_AND_TARGET' }
  | { kind: 'reject'; code: 'START_NOT_ON_MAP' | 'TARGET_NOT_ON_MAP'; location: string; mapId: string };

/**
 * タスクを作ってよいか。タイトルは前後の空白を取ってから確かめ、取ったものを返す（DISPATCH-173）。50 文字を超えたら断る（DISPATCH-133）。
 * 指定された出発地・目的地が使用する地図に無ければ断る（DISPATCH-135）。出発地と目的地が同じなら断る（DISPATCH-175）。
 * 地点を指定しないタスクは今どおり作る（割り当てのときに待ちの理由を付ける。DISPATCH-010・011）
 */
export function decideNewTask(
  task: { title: string; startLocation: string | null; targetLocation: string | null },
  map: { mapId: string; has: (name: string) => boolean },
): NewTaskDecision {
  const title = task.title.trim();
  if (!title) return { kind: 'reject', code: 'TITLE_BLANK' };
  if (isTaskTitleTooLong(title)) return { kind: 'reject', code: 'TITLE_TOO_LONG' };
  // 空の文字は、指定していないのと同じに扱う
  const start = task.startLocation || null;
  const target = task.targetLocation || null;
  // 確かめる順は端末の側と同じ（タイトル → 出発地と目的地が同じ → 地図に無い）
  if (start !== null && start === target) return { kind: 'reject', code: 'SAME_START_AND_TARGET' };
  if (start !== null && !map.has(start)) return { kind: 'reject', code: 'START_NOT_ON_MAP', location: start, mapId: map.mapId };
  if (target !== null && !map.has(target)) return { kind: 'reject', code: 'TARGET_NOT_ON_MAP', location: target, mapId: map.mapId };
  return { kind: 'accept', title };
}

// ---- 再発行（DISPATCH-120〜125）----

/** 再発行できる状態（失敗・取り消し済み） */
export const REISSUABLE_TASK_STATUSES: readonly TaskStatus[] = [TaskStatus.FAILED, TaskStatus.CANCELLED];

export type ReissueDecision = { kind: 'accept' } | { kind: 'reject'; code: 'TASK_NOT_REISSUABLE' | 'ALREADY_REISSUED' };

/** 再発行してよいか。失敗・取り消し済みのタスクから、1回だけ（alreadyReissued … そのタスクからもう再発行したか） */
export function decideReissue(status: TaskStatus, alreadyReissued: boolean): ReissueDecision {
  if (!REISSUABLE_TASK_STATUSES.includes(status)) return { kind: 'reject', code: 'TASK_NOT_REISSUABLE' };
  if (alreadyReissued) return { kind: 'reject', code: 'ALREADY_REISSUED' };
  return { kind: 'accept' };
}

// ---- 車両からの進捗（DISPATCH-045・070〜079）----

/** 車両が知らせてくる段階（docs/agv_protocol.md 2-4 の phase） */
export const TASK_PHASES = ['TO_START', 'LOADING', 'TO_TARGET', 'UNLOADING'] as const;
export type TaskPhase = (typeof TASK_PHASES)[number];
export const isTaskPhase = (v: unknown): v is TaskPhase => typeof v === 'string' && (TASK_PHASES as readonly string[]).includes(v);

/**
 * 車両が進捗として知らせてよい状態（実行中・完了・失敗・中止）。
 * 状態が入っていない・知らない値・割り当て待ち・割り当て済み（前に戻る状態）は、受け付けずに無視する（DISPATCH-078）
 */
export const REPORTABLE_PROGRESS_STATUSES: readonly TaskStatus[] = [TaskStatus.IN_PROGRESS, TaskStatus.COMPLETED, TaskStatus.FAILED, TaskStatus.CANCELLED];
export const isReportableProgressStatus = (v: unknown): v is TaskStatus => (REPORTABLE_PROGRESS_STATUSES as readonly unknown[]).includes(v);

/**
 * 割り当ての受け取りを待つ時間 [ミリ秒]。割り当ての命令からこの間に車両の受け取りが確かめられなければ、割り当て待ちに戻す（DISPATCH-027）。
 * 戻したあとも同じ時間は、その車両から届く進捗を行き違いとして無視し、過ぎたら異常とする（DISPATCH-029・028）
 */
export const ASSIGN_ACK_TIMEOUT_MS = 5000;

/**
 * 中止の命令の受け取りを待つ時間 [ミリ秒]。過ぎても中止の知らせが無ければ警告する（DISPATCH-040）。
 * この間に届いた実行中の進捗は行き違いとして無視し、過ぎたら異常とする（DISPATCH-041・042）
 */
export const CANCEL_ACK_TIMEOUT_MS = 5000;

export type ProgressDecision = { kind: 'accept' } | { kind: 'ignore'; code: 'NOT_ASSIGNED_TO_VEHICLE' | 'TASK_FINISHED' };

/**
 * 車両から届いた進捗を受け付けるか。
 *   - 担当でない車両から届いたものは無視する（DISPATCH-076）
 *   - 終わったタスク（Web で中止したものなど）を、遅れて届いた進捗で戻さない（DISPATCH-045）
 * 書き込むときも「終わっていないときだけ」書く（読んだあとに取り消されることがあるので。backend の application が条件付きで書く）
 */
export function decideProgress(task: { status: TaskStatus; assignedVehicleId: string | null }, vehicleId: string): ProgressDecision {
  if (task.assignedVehicleId !== vehicleId) return { kind: 'ignore', code: 'NOT_ASSIGNED_TO_VEHICLE' };
  if (isFinishedTask(task.status)) return { kind: 'ignore', code: 'TASK_FINISHED' };
  return { kind: 'accept' };
}
