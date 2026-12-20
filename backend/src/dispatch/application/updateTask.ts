// dispatch/application/updateTask.ts
// 状態の手動の変更と、内容の編集（PATCH /api/tasks/:id。spec/dispatch/task-lifecycle.feature の DISPATCH-100〜111）。
// 判断は domain の decideTaskEdit（内容を編集できるのは割り当て待ちだけ・手で変えてよい遷移）。
// 手で完了・失敗にしたら、取り消しと同じく担当の車両に中止の命令を送り、ほかの受け持ちが無く異常停止中・通信断でなければ待機中に戻す
// （domain の shouldReturnToIdle。DISPATCH-103・104）。中止を受け取ったかは cancelAck.ts が確かめる（DISPATCH-105〜107）。
//
// ロックの順番は 車両 → タスク（ports.ts。割り当て・取り消しと同じ）。取り消しと同じく、ロックせずに担当の車両を読み →
// 車両 → タスクの順にロックし → ロックしたあとのタスクで決め直す。車両を書き換えるのに担当が変わっていたら、何も書かずにやり直す
import { TaskStatus, VehicleStatus, decideTaskEdit, isFinishedTask, normalizePriority, shouldReturnToIdle, statusStamps } from '@ve-con/domain';
import type { CancelAck } from './cancelAck';
import type { DispatchEvent } from './events';
import type { Clock, DispatchReader, DispatchUnitOfWork, TaskContent, TaskRecord, VehicleCommands } from './ports';

const MAX_ATTEMPTS = 5;

export interface UpdateTaskInput {
  taskId: string;
  /** 変える内容（指定された項目だけ。項目の並びは履歴に残す順。優先度は丸める前） */
  content: TaskContent;
  /** 指定された状態（無ければ変えない） */
  nextStatus?: TaskStatus;
  /** 操作した人の名前（履歴に「（操作: 名前）」で残す。DISPATCH-101・110） */
  actorName: string;
}

export type UpdateTaskResult =
  | { kind: 'not_found' }
  | { kind: 'rejected'; code: 'TASK_NOT_EDITABLE' }
  | { kind: 'rejected'; code: 'BAD_TRANSITION'; from: TaskStatus; to: TaskStatus }
  | { kind: 'done'; task: TaskRecord; events: DispatchEvent[] };

export type UpdateTask = (input: UpdateTaskInput) => Promise<UpdateTaskResult>;

type TxOutcome =
  | Exclude<UpdateTaskResult, { kind: 'done' }>
  | { kind: 'retry' }
  /** abortedVehicleId … 手で終えたので、中止の命令を送る車両 */
  | { kind: 'done'; task: TaskRecord; releasedVehicleId: string | null; abortedVehicleId: string | null };

export interface UpdateTaskDeps {
  uow: DispatchUnitOfWork;
  reader: DispatchReader;
  clock: Clock;
  commands: Pick<VehicleCommands, 'cancelTask'>;
  /** 中止の命令を車両が受け取ったかの確かめ（DISPATCH-105〜107） */
  cancelAck: Pick<CancelAck, 'sent'>;
}

/** 送られた項目のうち、いまの値と違うもの（送られた並びのまま。日時は時刻で比べる） */
function changedFields(task: TaskRecord, content: TaskContent): (keyof TaskContent)[] {
  const same = (a: unknown, b: unknown) => (a instanceof Date && b instanceof Date ? a.getTime() === b.getTime() : a === b);
  return (Object.keys(content) as (keyof TaskContent)[]).filter((k) => content[k] !== undefined && !same(task[k], content[k]));
}

export function makeUpdateTask({ uow, reader, clock, commands, cancelAck }: UpdateTaskDeps): UpdateTask {
  const attempt = ({ taskId, content: raw, nextStatus, actorName }: UpdateTaskInput, lockedVehicleId: string | null) =>
    uow.run(async ({ tasks, vehicles, histories }): Promise<TxOutcome> => {
      // 車両 → タスクの順にロックする。自動割り当て・取り消しと同時に起きても、どちらかが終わってから最新の状態で進める
      if (lockedVehicleId) await vehicles.lock(lockedVehicleId);
      await tasks.lock(taskId);
      const task = await tasks.findById(taskId);
      if (!task) return { kind: 'not_found' };
      // 優先度は丸める（項目の並びは変えない）
      const content = raw.priority !== undefined ? { ...raw, priority: normalizePriority(raw.priority) } : raw;

      const contentChange = Object.keys(content).length > 0;
      const decision = decideTaskEdit(task.status, { contentChange, nextStatus });
      if (decision.kind === 'reject') return decision.code === 'BAD_TRANSITION' ? { kind: 'rejected', code: decision.code, from: decision.from, to: decision.to } : { kind: 'rejected', code: decision.code };

      const to = decision.statusTo;
      // 終わらせるなら担当の車両を書き換えるので、ロックした車両と同じでなければやり直す（まだ何も書いていない）
      const vehicleId = to && isFinishedTask(to) ? task.assignedVehicleId : null;
      if (vehicleId && vehicleId !== lockedVehicleId) return { kind: 'retry' };

      const updated = await tasks.updateIf(task.id, task.status, { ...content, ...(to ? { status: to, ...statusStamps(task, to, clock.now()) } : {}) });
      if (!updated) throw new Error(`タスク ${task.id} の状態がロックの中で変わりました`);

      let releasedVehicleId: string | null = null;
      if (to) {
        await histories.add(task.id, to, { kind: 'STATUS_CHANGED', from: task.status, to, actorName });
        if (vehicleId) {
          const others = await tasks.countActiveForVehicle(vehicleId, task.id);
          const vehicle = await vehicles.findById(vehicleId);
          if (vehicle && shouldReturnToIdle(vehicle.status, others) && (await vehicles.changeStatusIf(vehicleId, vehicle.status, VehicleStatus.IDLE))) {
            releasedVehicleId = vehicleId;
          }
        }
      } else {
        // 履歴には、値が実際に変わった項目だけを書く。画面は保存のたびに全部の項目を送るので、送られた項目をそのまま書かない（DISPATCH-110）
        const fields = changedFields(task, content);
        if (fields.length > 0) await histories.add(task.id, task.status, { kind: 'EDITED', fields, actorName });
      }
      return { kind: 'done', task: updated, releasedVehicleId, abortedVehicleId: vehicleId };
    });

  return async (input) => {
    let outcome: TxOutcome = { kind: 'retry' };
    for (let i = 0; i < MAX_ATTEMPTS && outcome.kind === 'retry'; i++) {
      const assignee = await reader.findTaskAssignee(input.taskId);
      outcome = await attempt(input, assignee?.assignedVehicleId ?? null);
    }
    if (outcome.kind === 'retry') throw new Error(`タスク ${input.taskId} の担当の車両が変わり続けたため、更新できませんでした`);
    if (outcome.kind !== 'done') return outcome;

    // 手で終えたら、取り消しと同じく車両に中止の命令を送る（コミットのあと。DISPATCH-103・104）
    if (outcome.abortedVehicleId) {
      cancelAck.sent({ taskId: input.taskId, vehicleId: outcome.abortedVehicleId, title: outcome.task.title, finishedByHand: true });
      commands.cancelTask(outcome.abortedVehicleId, input.taskId);
    }
    const events: DispatchEvent[] = [{ type: 'TasksChanged' }];
    if (outcome.releasedVehicleId) events.push({ type: 'VehicleStatusChanged', vehicleId: outcome.releasedVehicleId, status: VehicleStatus.IDLE, emergencyReasonCleared: false });
    // 内容の変更（予定日時・自動割り当ての対象）や、車両が空いたとき。自動割り当てをやり直す
    events.push({ type: 'TaskUpdated', taskId: input.taskId });
    return { kind: 'done', task: outcome.task, events };
  };
}
