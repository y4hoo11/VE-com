// dispatch/application/cancelTask.ts
// タスクの取り消し（spec/dispatch/cancel-task.feature）。割り当て待ちは取り消し、割り当て済み・実行中は中止（車両に中止の命令を送る）、
// 終わったものは断る（判断は domain の decideCancel）。
//
// ロックの順番は 車両 → タスク（ports.ts。割り当てと同じ）。中止するときは担当の車両もロックしたいが、どの車両かはタスクを読むまで分からない。
// そこで、ロックせずに担当の車両を読み → 車両 → タスクの順にロックし → ロックしたあとのタスクで決め直す。
// その間に別の車両へ割り当てられていたら（割り当て待ちだったタスクに自動割り当てが先に書き込んだなど）、何も書かずにやり直す
import { TaskStatus, VehicleStatus, decideCancel, shouldReturnToIdle } from '@ve-con/domain';
import type { DispatchEvent } from './events';
import type { CancelAck } from './cancelAck';
import type { Clock, DispatchReader, DispatchUnitOfWork, Logger, VehicleCommands, VehicleLog } from './ports';
import { recordAfterCommit } from './recordVehicleLog';

// やり直す回数の上限。超えるのは、取り消しのたびに担当の車両が変わり続けるときだけ
const MAX_ATTEMPTS = 5;

export interface CancelTaskInput {
  taskId: string;
  actorName: string; // 操作した人（履歴と記録に残す）
}

export type CancelTaskResult =
  | { kind: 'not_found' }
  | { kind: 'rejected'; code: 'TASK_ALREADY_FINISHED' }
  | {
      kind: 'done';
      decision: 'cancel' | 'abort';
      /** 中止の命令を送った車両（送らなかったら null） */
      commandedVehicleId: string | null;
      /** 中止の命令を送ったとき、車両との通信網につながっていたか（つながっていなければ、命令はまだ届いていない） */
      connected: boolean;
      events: DispatchEvent[];
    };

export type CancelTask = (input: CancelTaskInput) => Promise<CancelTaskResult>;

export interface CancelTaskDeps {
  uow: DispatchUnitOfWork;
  reader: DispatchReader;
  commands: VehicleCommands;
  vehicleLog: VehicleLog;
  clock: Clock;
  logger: Logger;
  /** 中止の命令を車両が受け取ったかの確かめ（DISPATCH-039〜044） */
  cancelAck: Pick<CancelAck, 'sent'>;
}

type TxOutcome =
  | { kind: 'not_found' }
  | { kind: 'rejected'; code: 'TASK_ALREADY_FINISHED' }
  | { kind: 'retry' }
  | { kind: 'done'; decision: 'cancel' | 'abort'; title: string; vehicleId: string | null; released: boolean };

export function makeCancelTask({ uow, reader, commands, vehicleLog, clock, logger, cancelAck }: CancelTaskDeps): CancelTask {
  const attempt = (taskId: string, actorName: string, lockedVehicleId: string | null) =>
    uow.run(async ({ tasks, vehicles, histories }): Promise<TxOutcome> => {
      // 車両 → タスクの順にロックする。自動割り当てと同時に起きても、どちらかが終わってから最新の状態で進める
      if (lockedVehicleId) await vehicles.lock(lockedVehicleId);
      await tasks.lock(taskId);
      const task = await tasks.findById(taskId);
      if (!task) return { kind: 'not_found' };

      // 二重実行で終了日時の上書きや履歴の重複が起きないよう、終わったものは断る
      const decision = decideCancel(task.status);
      if (decision.kind === 'reject') return { kind: 'rejected', code: decision.code };

      // 割り当て済み・実行中なら「中止」。担当の車両に中止の命令を送る
      const vehicleId = decision.kind === 'abort' ? task.assignedVehicleId : null;
      if (vehicleId && vehicleId !== lockedVehicleId) return { kind: 'retry' }; // ロックした車両と違う。まだ何も書いていない

      if (!(await tasks.changeStatusIf(task.id, task.status, decision.to, { completedAt: clock.now() }))) {
        throw new Error(`タスク ${task.id} の状態がロックの中で変わりました`);
      }
      await histories.add(task.id, TaskStatus.CANCELLED, {
        kind: decision.kind === 'abort' ? 'ABORTED' : 'CANCELLED',
        title: task.title,
        actorName,
      });

      // 車両にほかの受け持ちのタスクがなく、異常でもなければ待機中に戻す
      let released = false;
      if (vehicleId) {
        const others = await tasks.countActiveForVehicle(vehicleId, task.id);
        const vehicle = await vehicles.findById(vehicleId);
        if (vehicle && shouldReturnToIdle(vehicle.status, others)) {
          released = await vehicles.changeStatusIf(vehicleId, vehicle.status, VehicleStatus.IDLE);
        }
      }
      return { kind: 'done', decision: decision.kind, title: task.title, vehicleId, released };
    });

  return async ({ taskId, actorName }) => {
    let outcome: TxOutcome = { kind: 'retry' };
    for (let i = 0; i < MAX_ATTEMPTS && outcome.kind === 'retry'; i++) {
      const assignee = await reader.findTaskAssignee(taskId);
      outcome = await attempt(taskId, actorName, assignee?.assignedVehicleId ?? null);
    }
    if (outcome.kind === 'retry') throw new Error(`タスク ${taskId} の担当の車両が変わり続けたため、取り消せませんでした`);
    if (outcome.kind !== 'done') return outcome;

    const events: DispatchEvent[] = [];
    let connected = true;
    if (outcome.vehicleId) {
      cancelAck.sent({ taskId, vehicleId: outcome.vehicleId, title: outcome.title });
      commands.cancelTask(outcome.vehicleId, taskId);
      await recordAfterCommit(vehicleLog, logger, outcome.vehicleId, { kind: 'TASK_ABORTED', title: outcome.title, actorName });
      if (outcome.released) events.push({ type: 'VehicleStatusChanged', vehicleId: outcome.vehicleId, status: VehicleStatus.IDLE, emergencyReasonCleared: false });
      connected = commands.isConnected();
    }
    events.push({ type: 'TasksChanged' });
    if (outcome.vehicleId && outcome.released) events.push({ type: 'VehicleFreed', vehicleId: outcome.vehicleId });

    return { kind: 'done', decision: outcome.decision, commandedVehicleId: outcome.vehicleId, connected, events };
  };
}
