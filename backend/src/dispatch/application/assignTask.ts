// dispatch/application/assignTask.ts
// 割り当ての書き込み（手動の割り当てと自動割り当ての両方で使う）。
// 手動の割り当てと自動割り当てが同時に走っても、1つのタスクに2台・1台に2タスクにならないように、
// 車両の行をロックしてから（ロックの順番は 車両 → タスク。ports.ts）、最新の車両で割り当ててよいかを確かめ直し、
// 「タスクが割り当て待ちのまま」「車両がほかのタスクを持っていない」ときだけ書き換える。間に合わなかったら conflict を返す
import { VehicleStatus, TaskStatus, type VehicleBlocker } from '@ve-con/domain';
import type { DispatchEvent } from './events';
import { recordAfterCommit } from './recordVehicleLog';
import type { AssignBasis, AssignSource, DispatchUnitOfWork, Logger, TaskRecord, VehicleCommands, VehicleLog, VehicleRecord } from './ports';

/** 割り当てられなかった理由（ほかの割り当て・取り消し・車両の状態の変化と同時に起きた） */
export type AssignConflict =
  | { code: 'VEHICLE_NOT_FOUND' }
  | { code: 'VEHICLE_BLOCKED'; blocker: VehicleBlocker }
  | { code: 'TASK_NOT_PENDING' };

export type AssignResult = { ok: true; task: TaskRecord; events: DispatchEvent[] } | { ok: false; conflict: AssignConflict };

export interface AssignTaskInput {
  taskId: string;
  vehicleId: string;
  source: AssignSource;
  /** 自動割り当てでその車両を選んだ根拠（履歴と記録に残す） */
  basis?: AssignBasis;
  /**
   * ロックしたあとの最新の車両で、割り当ててよいかをもう一度確かめる（だめなら理由を返す）。
   * 確かめてからここまでの間に、異常・オフライン・手動操縦・緊急停止になっていることがあるため。
   * 「ほかのタスクの担当中」は、ここでは見ない（このユースケースが DB で確かめる）
   */
  check?: (vehicle: VehicleRecord) => VehicleBlocker | null;
}

export type AssignTask = (input: AssignTaskInput) => Promise<AssignResult>;

export interface AssignTaskDeps {
  uow: DispatchUnitOfWork;
  commands: VehicleCommands;
  vehicleLog: VehicleLog;
  logger: Logger;
}

export function makeAssignTask({ uow, commands, vehicleLog, logger }: AssignTaskDeps): AssignTask {
  return async ({ taskId, vehicleId, source, basis, check }) => {
    const outcome = await uow.run(async ({ tasks, vehicles, histories }): Promise<{ ok: true; task: TaskRecord } | { ok: false; conflict: AssignConflict }> => {
      // 同じ車両への割り当てを1つずつにする（このトランザクションが終わるまで、ほかは待つ）
      if (!(await vehicles.lock(vehicleId))) return { ok: false, conflict: { code: 'VEHICLE_NOT_FOUND' } };
      const vehicle = await vehicles.findById(vehicleId);
      if (!vehicle) return { ok: false, conflict: { code: 'VEHICLE_NOT_FOUND' } };
      const blocker = check?.(vehicle);
      if (blocker) return { ok: false, conflict: { code: 'VEHICLE_BLOCKED', blocker } };
      if ((await tasks.countActiveForVehicle(vehicleId)) > 0) return { ok: false, conflict: { code: 'VEHICLE_BLOCKED', blocker: { code: 'BUSY' } } };

      // まだ割り当て待ちのときだけ（その間に取り消し・ほかの車両へ割り当てられていたら false）。ここでタスクの行もロックされる
      if (!(await tasks.assignIfPending(taskId, vehicleId))) return { ok: false, conflict: { code: 'TASK_NOT_PENDING' } };
      // 車両はロックしているので、読んだときの状態のままのはず。変わっていたら全部取り消す
      if (!(await vehicles.changeStatusIf(vehicleId, vehicle.status, VehicleStatus.RUNNING))) {
        throw new Error(`車両 ${vehicleId} の状態がロックの中で変わりました`);
      }
      await histories.add(taskId, TaskStatus.ASSIGNED, { kind: 'ASSIGNED', source, vehicleId, basis: basis ?? null });
      const task = await tasks.findById(taskId);
      if (!task) throw new Error(`割り当てたタスク ${taskId} が読めません`);
      return { ok: true, task };
    });
    if (!outcome.ok) return outcome;

    const { task } = outcome;
    const how = source === 'auto' ? '自動割り当て' : '割り当て';
    logger.info({
      event: 'TASK_ASSIGNED',
      msg: `[${how}] タスク [${task.title}] を ${vehicleId} に割り当てた${basis ? `（${basis.startLocation} まで約 ${basis.distanceM.toFixed(1)} m、電池 ${basis.batteryLevel}%）` : ''}`,
      taskId: task.id,
      vehicleId,
      detail: { source, ...(basis ? { basis } : {}) },
    });

    // 車両に割り当ての命令を送る（11.1：送れなかったときの手当てはまだ無い。outbox などは別の PR）
    commands.assignTask(vehicleId, { taskId: task.id, title: task.title, startLocation: task.startLocation, targetLocation: task.targetLocation });
    await recordAfterCommit(vehicleLog, logger, vehicleId, { kind: 'TASK_ASSIGNED', title: task.title, source, basis: basis ?? null });

    return {
      ok: true,
      task,
      events: [{ type: 'VehicleStatusChanged', vehicleId, status: VehicleStatus.RUNNING, emergencyReasonCleared: true }, { type: 'TasksChanged' }],
    };
  };
}
