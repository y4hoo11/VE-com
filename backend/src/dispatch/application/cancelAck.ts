// dispatch/application/cancelAck.ts
// 取り消して・手で完了・失敗にして中止の命令を送ったあと、車両がその中止を受け取ったかの確かめ
// （spec/dispatch/cancel-task.feature の DISPATCH-039〜044、task-lifecycle.feature の DISPATCH-105〜107）。
//   - 受け取りの印は、車両から届く「中止した」という知らせ（状態が取り消し済みの進捗。DISPATCH-039）
//   - 見回り（inbound/ackWatcher.ts）が checkTimeouts を呼ぶ。中止の命令から 5000 ミリ秒たっても印が無ければ、車両の記録に警告を残す（DISPATCH-040）
//   - 取り消したタスクに、その車両から進捗が届いたとき：
//       完了 … いつでもタスクを完了にする（荷物が実際に届いたため。DISPATCH-043）。DB だけで決める
//       失敗 … いつでも無視する（DISPATCH-044）
//       実行中 … 中止の命令から 5000 ミリ秒のうちで、まだ印が無ければ行き違いとして無視する（DISPATCH-042）。
//               過ぎていたか、印のあとなら、異常として記録し、緊急停止をかける（1回だけ。DISPATCH-041）
//   - 手で完了・失敗にしたタスクも、中止の知らせ・届いていない警告・実行中の進捗は同じに扱う（DISPATCH-105〜107）。
//     完了・失敗の進捗は無視する（DISPATCH-075）。中止の命令を送っていない（覚えていない）終わったタスクの進捗も無視する
//   中止の命令を送った時刻と印はメモリに持つ。再起動すると忘れ、そのあとの実行中・取り消し済みの進捗は、終わったタスクの進捗として黙って無視する
import { CANCEL_ACK_TIMEOUT_MS, TaskStatus, type TaskPhase } from '@ve-con/domain';
import type { DispatchEvent } from './events';
import { recordAfterCommit } from './recordVehicleLog';
import type { Clock, DispatchUnitOfWork, EmergencyStopper, Logger, TaskRecord, VehicleLog } from './ports';

// 覚えておく長さ。これより前に送った中止の命令は忘れる（メモリが増え続けないように）
const KEEP_MS = 60 * 60 * 1000;

export interface CancelAck {
  /** 中止の命令を送る（送る直前に呼ぶ。命令より先に印が届いても取りこぼさないように） */
  sent(input: { taskId: string; vehicleId: string; title: string; finishedByHand?: boolean }): void;
  /** 中止の命令から 5000 ミリ秒たっても印が無いものを、車両の記録に警告として残す（見回りから呼ぶ） */
  checkTimeouts(): Promise<DispatchEvent[]>;
  /** 終わった（取り消し済み・完了・失敗の）タスクに、担当だった車両から進捗が届いた */
  progressAfterAbort(task: TaskRecord, report: { vehicleId: string; status: TaskStatus; phase: TaskPhase | null; message: string }): Promise<DispatchEvent[]>;
}

export interface CancelAckDeps {
  uow: DispatchUnitOfWork;
  vehicleLog: VehicleLog;
  safety: EmergencyStopper;
  clock: Clock;
  logger: Logger;
}

interface Sent {
  vehicleId: string;
  title: string;
  finishedByHand: boolean; // 手で完了・失敗にした（取り消しでない）
  at: number;
  acked: boolean; // 中止の知らせが届いた
  warned: boolean; // 届いていないと警告した
  stopped: boolean; // 異常として緊急停止をかけた
}

export function makeCancelAck({ uow, vehicleLog, safety, clock, logger }: CancelAckDeps): CancelAck {
  const sentByTask = new Map<string, Sent>();
  const now = () => clock.now().getTime();

  return {
    sent({ taskId, vehicleId, title, finishedByHand = false }) {
      sentByTask.set(taskId, { vehicleId, title, finishedByHand, at: now(), acked: false, warned: false, stopped: false });
    },

    async checkTimeouts() {
      const t = now();
      for (const [taskId, s] of sentByTask) {
        if (t - s.at >= KEEP_MS) {
          sentByTask.delete(taskId);
          continue;
        }
        if (s.acked || s.warned || t - s.at < CANCEL_ACK_TIMEOUT_MS) continue;
        s.warned = true;
        logger.warn({ event: 'TASK_ABORT_NOT_ACKNOWLEDGED', msg: `${s.vehicleId} がタスク [${s.title}] の中止を受け取ったか確かめられない`, taskId, vehicleId: s.vehicleId });
        await recordAfterCommit(vehicleLog, logger, s.vehicleId, { kind: 'TASK_ABORT_NOT_ACKNOWLEDGED', title: s.title });
      }
      return [];
    },

    async progressAfterAbort(task, report) {
      const { vehicleId } = report;
      const s = sentByTask.get(task.id);
      const mine = s && s.vehicleId === vehicleId ? s : null;
      // 取り消していない終わったタスク（手で完了・失敗にした・車両が終えた）は、中止の命令を覚えているときだけ見る（DISPATCH-075）
      if (task.status !== TaskStatus.CANCELLED && (!mine || report.status === TaskStatus.COMPLETED)) return [];

      switch (report.status) {
        case TaskStatus.CANCELLED: {
          // 中止の知らせ＝受け取りの印（1回だけ記録する）
          if (!mine || mine.acked) return [];
          mine.acked = true;
          await recordAfterCommit(vehicleLog, logger, vehicleId, { kind: 'TASK_ABORT_ACKNOWLEDGED', title: task.title });
          return [];
        }
        case TaskStatus.COMPLETED: {
          // 荷物は届いたので完了にする。取り消しのあとに別の書き込みがあったら何もしない
          const done = await uow.run(async ({ tasks, histories }) => {
            if (!(await tasks.changeStatusIf(task.id, TaskStatus.CANCELLED, TaskStatus.COMPLETED, { completedAt: clock.now() }))) return false;
            await histories.add(task.id, TaskStatus.COMPLETED, { kind: 'COMPLETED_AFTER_CANCEL', vehicleId });
            return true;
          });
          if (!done) return [];
          sentByTask.delete(task.id);
          await recordAfterCommit(vehicleLog, logger, vehicleId, { kind: 'TASK_PROGRESS', title: task.title, status: TaskStatus.COMPLETED, phase: report.phase, message: report.message });
          return [{ type: 'TasksChanged' }];
        }
        case TaskStatus.IN_PROGRESS: {
          if (!mine || mine.stopped) return [];
          if (!mine.acked && now() - mine.at < CANCEL_ACK_TIMEOUT_MS) return []; // 行き違い
          mine.stopped = true;
          const what = mine.finishedByHand ? '終えた' : '取り消した';
          logger.error({ event: 'TASK_PROGRESS_AFTER_ABORT', msg: `${vehicleId} が、${what}タスク [${task.title}] を進めているので、緊急停止をかけた`, taskId: task.id, vehicleId });
          await recordAfterCommit(vehicleLog, logger, vehicleId, { kind: mine.finishedByHand ? 'TASK_PROGRESS_AFTER_FINISH' : 'TASK_PROGRESS_AFTER_ABORT', title: task.title });
          await safety.emergencyStop(vehicleId);
          return [];
        }
        default:
          return []; // 失敗はいつでも無視する（DISPATCH-044）
      }
    },
  };
}
