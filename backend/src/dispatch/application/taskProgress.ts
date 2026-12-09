// dispatch/application/taskProgress.ts
// 車両からの進捗（MQTT の agv/{id}/task。docs/agv_protocol.md 2-4。spec/dispatch/task-lifecycle.feature の DISPATCH-070〜079・045）。
// これが無いと、実機のタスクは割り当て済みのまま完了にならない。
//
// 2つに分ける。入口（inbound/taskProgressReceiver.ts）が順に呼び、あいだで画面に進捗を知らせる（DB に書く前に、毎回知らせる）：
//   1. accept … タスクを読み（ロックしない）、受け付けるかを決める（domain の decideProgress）
//   2. record … 状態か段階が変わったときだけ、「終わっていないときだけ」の条件で書く（読んだあとに取り消されていたら書かない。DISPATCH-045）
// 同じ内容を何度も書かないための前回の値は、ここがメモリに持つ（再起動すると消え、次の進捗をもう一度書く。docs/architecture.md の 11.1 の表）
import { TaskStatus, decideProgress, isFinishedTask, statusStamps, type TaskPhase } from '@ve-con/domain';
import type { DispatchEvent } from './events';
import type { AssignAck } from './assignAck';
import type { CancelAck } from './cancelAck';
import { recordAfterCommit } from './recordVehicleLog';
import type { Clock, DispatchReader, DispatchUnitOfWork, Logger, TaskRecord, VehicleLog } from './ports';

export interface TaskProgressReport {
  vehicleId: string;
  taskId: string;
  status: TaskStatus;
  phase: TaskPhase | null;
  /** 0〜100（無ければ null） */
  progress: number | null;
  message: string;
}

/** タスクでない移動（地点へ移動・ホームへ戻る）の結果。taskId が無いもの */
export interface MoveResultReport {
  vehicleId: string;
  command: 'GOTO' | 'RETURN_HOME';
  goal: string;
  result: 'COMPLETED' | 'FAILED';
  message: string;
}

export type AcceptProgressResult =
  | { kind: 'ignored' }
  /** 終わったタスクの進捗を、ここで手当てし終えた（DISPATCH-039〜044・105〜107）。events を送るだけで、record は呼ばない */
  | { kind: 'handled'; events: DispatchEvent[] }
  | { kind: 'accepted'; task: TaskRecord; events: DispatchEvent[] };

export interface TaskProgress {
  accept(report: TaskProgressReport): Promise<AcceptProgressResult>;
  /** accept で受け付けたものを書く。task は accept が読んだタスク */
  record(report: TaskProgressReport, task: TaskRecord): Promise<DispatchEvent[]>;
  /** 状態が入っていない・知らない値・前に戻る状態の進捗が届いた。無視して、開発者向けの記録に警告を残す（DISPATCH-078） */
  unknownStatus(report: { vehicleId: string; taskId: string; status: string | null }): void;
  /** タスクでない移動が終わった。DB のタスクとは結び付けず、車両の記録にだけ残す（失敗は画面のお知らせにも出る） */
  moveFinished(report: MoveResultReport): Promise<void>;
}

export interface TaskProgressDeps {
  uow: DispatchUnitOfWork;
  reader: DispatchReader;
  vehicleLog: VehicleLog;
  clock: Clock;
  logger: Logger;
  /** 割り当て待ちに戻したタスクの進捗の判断（DISPATCH-028・029） */
  assignAck: Pick<AssignAck, 'progressFromReturnedVehicle'>;
  /** 取り消した・手で終えたタスクの進捗の判断（DISPATCH-039〜044・105〜107） */
  cancelAck: Pick<CancelAck, 'progressAfterAbort'>;
}

export function makeTaskProgress({ uow, reader, vehicleLog, clock, logger, assignAck, cancelAck }: TaskProgressDeps): TaskProgress {
  // taskId → "status:phase"（同じ内容を何度も DB に書かないため）
  const lastState = new Map<string, string>();

  return {
    async accept(report) {
      const task = await reader.findTask(report.taskId);
      if (!task) return { kind: 'ignored' }; // DB に無いタスク（テスト用に送ったものなど）は無視
      const decision = decideProgressFor(task, report.vehicleId);
      if (decision === 'NOT_ASSIGNED_TO_VEHICLE') {
        // 割り当て待ちに戻したタスクなら、行き違いか異常かをそちらで決める（DISPATCH-028・029）
        const returned = await assignAck.progressFromReturnedVehicle({
          taskId: report.taskId,
          vehicleId: report.vehicleId,
          title: task.title,
          finished: isFinishedTask(report.status),
        });
        if (returned !== 'not_returned') return { kind: 'ignored' };
        logger.warn({
          event: 'TASK_PROGRESS_IGNORED',
          msg: `${report.taskId} は ${report.vehicleId} に割り当てられていないので、進捗を無視した`,
          taskId: report.taskId,
          vehicleId: report.vehicleId,
        });
      }
      // 終わったタスクに、担当だった車両から届いた進捗。取り消し・手で終えたあとの中止の確かめ（DISPATCH-039〜044・105〜107）
      if (decision === 'TASK_FINISHED') {
        return { kind: 'handled', events: await cancelAck.progressAfterAbort(task, report) };
      }
      if (decision) return { kind: 'ignored' };
      const { taskId, vehicleId, status, phase, progress, message } = report;
      return { kind: 'accepted', task, events: [{ type: 'TaskProgressReported', taskId, vehicleId, status, phase, progress, message }] };
    },

    async record(report, task) {
      const { taskId, vehicleId, status, phase, message } = report;
      const key = `${status}:${phase ?? ''}`;
      if (lastState.get(taskId) === key) return []; // 状態が変わったときだけ DB に書く
      lastState.set(taskId, key);

      const written = await uow.run(async ({ tasks, histories }) => {
        if (!(await tasks.reportProgressIfUnfinished(taskId, vehicleId, { status, ...statusStamps(task, status, clock.now()) }))) return false;
        await histories.add(taskId, status, { kind: 'PROGRESS', phase, message });
        return true;
      });
      if (!written) {
        lastState.delete(taskId);
        return [];
      }
      // 割り当て済みのタスクに最初の知らせが届いた＝車両が受け取った（DISPATCH-025）
      if (task.status === TaskStatus.ASSIGNED && status !== TaskStatus.ASSIGNED) {
        await recordAfterCommit(vehicleLog, logger, vehicleId, { kind: 'TASK_ACKNOWLEDGED', title: task.title });
      }
      await recordAfterCommit(vehicleLog, logger, vehicleId, { kind: 'TASK_PROGRESS', title: task.title, status, phase, message });

      const events: DispatchEvent[] = [{ type: 'TasksChanged' }];
      if (isFinishedTask(status)) {
        lastState.delete(taskId);
        events.push({ type: 'TaskFinishedByVehicle', taskId, vehicleId }); // 車両が空いたかもしれない
      }
      return events;
    },

    unknownStatus({ vehicleId, taskId, status }) {
      logger.warn({
        event: 'TASK_PROGRESS_UNKNOWN',
        msg: `${taskId} の進捗の状態（${status ?? '入っていない'}）は受け付けないので、無視した`,
        taskId,
        vehicleId,
        detail: { status },
      });
    },

    async moveFinished({ vehicleId, command, goal, result, message }) {
      await vehicleLog.record(vehicleId, { kind: 'MOVE_FINISHED', command, goal, result, message });
    },
  };
}

// 無視する理由（受け付けるなら null）
function decideProgressFor(task: TaskRecord, vehicleId: string) {
  const d = decideProgress(task, vehicleId);
  return d.kind === 'ignore' ? d.code : null;
}
