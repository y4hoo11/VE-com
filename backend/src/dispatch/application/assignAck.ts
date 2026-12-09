// dispatch/application/assignAck.ts
// 割り当てを車両が受け取ったかの確かめ（spec/dispatch/auto-assign.feature の DISPATCH-025・027〜029）。
//   - 受け取りの印は、車両から届く最初の実行中の知らせ（割り当て済みのタスクが実行中に変わる。taskProgress.ts が記録する：DISPATCH-025）
//   - 見回り（inbound/assignAckWatcher.ts）が checkTimeouts を呼ぶ。割り当て（タスクの履歴の時刻）から 5000 ミリ秒たっても
//     割り当て済みのままなら、割り当て待ちに戻し、念のため中止の命令を送る（DISPATCH-027）。DB で決めるので、再起動しても残らない
//   - 戻したタスクの進捗がその車両から届いたら、戻してから 5000 ミリ秒のうちは行き違いとして無視し（DISPATCH-029）、
//     過ぎていたら異常として記録し、緊急停止をかける（DISPATCH-028）。戻した時刻はメモリに持つ（再起動すると忘れ、
//     そのあとの進捗は、担当でない車両の進捗として無視する：DISPATCH-076）
import { ASSIGN_ACK_TIMEOUT_MS, TaskStatus } from '@ve-con/domain';
import type { DispatchEvent } from './events';
import { recordAfterCommit } from './recordVehicleLog';
import type { Clock, DispatchReader, DispatchUnitOfWork, EmergencyStopper, Logger, VehicleCommands, VehicleLog } from './ports';

/** 担当でない車両から進捗が届いたときの判断。not_returned … 戻したタスクではない（ほかの判断に任せる） */
export type ProgressAfterReturn = 'not_returned' | 'crossed' | 'abnormal';

export interface AssignAck {
  /** 割り当てから 5000 ミリ秒たっても受け取りが確かめられないタスクを、割り当て待ちに戻す（見回りから呼ぶ） */
  checkTimeouts(): Promise<DispatchEvent[]>;
  /** 担当でない車両から、そのタスクの進捗が届いた。戻したタスクなら、行き違いか異常かを決めて手当てする */
  progressFromReturnedVehicle(input: { taskId: string; vehicleId: string; title: string; finished: boolean }): Promise<ProgressAfterReturn>;
}

export interface AssignAckDeps {
  uow: DispatchUnitOfWork;
  reader: DispatchReader;
  commands: VehicleCommands;
  vehicleLog: VehicleLog;
  safety: EmergencyStopper;
  clock: Clock;
  logger: Logger;
}

export function makeAssignAck({ uow, reader, commands, vehicleLog, safety, clock, logger }: AssignAckDeps): AssignAck {
  // taskId → 戻した車両と時刻。stopped … 異常として緊急停止をかけた（同じタスクの進捗で何度もかけない）
  const returned = new Map<string, { vehicleId: string; at: number; stopped: boolean }>();
  let checking = false;

  return {
    async checkTimeouts() {
      if (checking) return []; // 前の見回りが終わっていなければ、重ねない
      checking = true;
      try {
        const now = clock.now().getTime();
        const events: DispatchEvent[] = [];
        for (const t of await reader.assignedTasks()) {
          // 割り当てた時刻が分からない（履歴の無い）タスクは戻さない。割り当てると必ず履歴に残るので、ふつうは起きない
          if (!t.assignedAt || now - t.assignedAt.getTime() < ASSIGN_ACK_TIMEOUT_MS) continue;
          // 割り当て済みのまま、同じ車両に割り当てているときだけ戻す（その間に受け取り・取り消しがあれば何もしない）
          const reverted = await uow.run(async ({ tasks, histories }) => {
            if (!(await tasks.revertToPendingIf(t.id, t.assignedVehicleId))) return false;
            await histories.add(t.id, TaskStatus.PENDING, { kind: 'ACK_TIMEOUT', vehicleId: t.assignedVehicleId });
            return true;
          });
          if (!reverted) continue;
          returned.set(t.id, { vehicleId: t.assignedVehicleId, at: now, stopped: false });
          // 車両が受け取っていたときのために、念のため中止の命令を送る
          commands.cancelTask(t.assignedVehicleId, t.id);
          logger.warn({
            event: 'TASK_ACK_TIMEOUT',
            msg: `${t.assignedVehicleId} の受け取りが ${ASSIGN_ACK_TIMEOUT_MS} ミリ秒確かめられないので、タスク [${t.title}] を割り当て待ちに戻した`,
            taskId: t.id,
            vehicleId: t.assignedVehicleId,
          });
          await recordAfterCommit(vehicleLog, logger, t.assignedVehicleId, { kind: 'TASK_ACK_TIMEOUT', title: t.title });
          events.push({ type: 'TasksChanged' }, { type: 'TaskReturnedToPending', taskId: t.id, vehicleId: t.assignedVehicleId });
        }
        return events;
      } finally {
        checking = false;
      }
    },

    async progressFromReturnedVehicle({ taskId, vehicleId, title, finished }) {
      const r = returned.get(taskId);
      if (!r || r.vehicleId !== vehicleId) return 'not_returned';
      // 車両がそのタスクを終えた（中止・完了・失敗）と知らせてきたら、もう覚えておかない
      if (finished) returned.delete(taskId);
      if (r.stopped || clock.now().getTime() - r.at < ASSIGN_ACK_TIMEOUT_MS) return 'crossed';
      r.stopped = true;
      logger.error({
        event: 'TASK_PROGRESS_AFTER_RETURN',
        msg: `${vehicleId} が、割り当て待ちに戻したタスク [${title}] を進めているので、緊急停止をかけた`,
        taskId,
        vehicleId,
      });
      await recordAfterCommit(vehicleLog, logger, vehicleId, { kind: 'TASK_PROGRESS_AFTER_RETURN', title });
      await safety.emergencyStop(vehicleId);
      return 'abnormal';
    },
  };
}
