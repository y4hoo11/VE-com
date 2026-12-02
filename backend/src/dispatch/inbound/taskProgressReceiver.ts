// dispatch/inbound/taskProgressReceiver.ts
// 車両からの進捗（MQTT の agv/{id}/task）の受け取り口。形は docs/agv_protocol.md 2-4:
//   {"taskId":"…","status":"IN_PROGRESS","phase":"TO_START","progress":35,"message":"…"}
//   taskId が null のときは、タスクではない単発の移動（GOTO / RETURN_HOME）の結果（command・goal が付く）
// MQTT の受信（shared/mqttInbox.ts。車両ごとに1列）は、ここを呼ぶだけ（main/server.ts でつなぐ）。
// 受け取る（形を確かめて運行管理の型に直す）→ ユースケースを呼ぶ → イベントを送る。判断は持たない
import { TaskStatus, isTaskPhase } from '@ve-con/domain';
import type { DispatchEventPublisher } from '../application/events';
import type { TaskProgress } from '../application/taskProgress';

export type TaskProgressReceiver = (vehicleId: string, message: Record<string, unknown>) => Promise<void>;

const isTaskStatus = (s: unknown): s is TaskStatus => (Object.values(TaskStatus) as unknown[]).includes(s);

export function makeTaskProgressReceiver({ progress, events }: { progress: TaskProgress; events: DispatchEventPublisher }): TaskProgressReceiver {
  return async (vehicleId, msg) => {
    const message = typeof msg.message === 'string' ? msg.message : '';
    const taskId = typeof msg.taskId === 'string' ? msg.taskId : '';
    if (!taskId) {
      // タスクではない移動は、終わったとき（完了・失敗）だけ記録に残す
      const command = msg.command === 'RETURN_HOME' || msg.command === 'GOTO' ? msg.command : null;
      const result = msg.status === TaskStatus.FAILED || msg.status === TaskStatus.COMPLETED ? msg.status : null;
      if (!command || !result) return;
      const goal = typeof msg.goal === 'string' && msg.goal ? msg.goal : '';
      await progress.moveFinished({ vehicleId, command, goal, result, message });
      return;
    }

    const report = {
      vehicleId,
      taskId,
      status: isTaskStatus(msg.status) ? msg.status : TaskStatus.IN_PROGRESS,
      phase: isTaskPhase(msg.phase) ? msg.phase : null,
      progress: typeof msg.progress === 'number' && Number.isFinite(msg.progress) ? Math.max(0, Math.min(100, msg.progress)) : null,
      message,
    };
    const accepted = await progress.accept(report);
    if (accepted.kind !== 'accepted') return;
    // 画面には毎回送る（進捗バー用）。DB に書く前に送る
    events.publish(accepted.events);
    events.publish(await progress.record(report, accepted.task));
  };
}
