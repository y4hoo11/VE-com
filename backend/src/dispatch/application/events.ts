// dispatch/application/events.ts
// ユースケースが返すドメインイベント。ユースケースは画面に直接知らせず、イベントを返す。
// 入口（inbound）が受け取って publish し、main/dispatch.ts で組み立てた購読者が画面に知らせる・自動割り当てをやり直す（docs/architecture.md の 11.1）
import type { TaskPhase, TaskStatus, VehicleStatus } from '@ve-con/domain';

export type DispatchEvent =
  /** タスクの一覧が変わった（画面は一覧を取り直す） */
  | { type: 'TasksChanged' }
  /** 車両の状態を変えた。emergencyReasonCleared … 緊急停止の理由を消したことも知らせるか */
  | { type: 'VehicleStatusChanged'; vehicleId: string; status: VehicleStatus; emergencyReasonCleared: boolean }
  /** 車両が空いた（自動割り当てを、見回りを待たずにやり直す） */
  | { type: 'VehicleFreed'; vehicleId: string }
  /** タスクを作った・再発行した・編集した（状態の手動の変更も）。自動割り当てを、見回りを待たずにやり直す */
  | { type: 'TaskCreated'; taskId: string }
  | { type: 'TaskReissued'; taskId: string; sourceTaskId: string }
  | { type: 'TaskUpdated'; taskId: string }
  /** 車両の受け取りが確かめられず、割り当て待ちに戻した（自動割り当てを、見回りを待たずにやり直す。DISPATCH-027） */
  | { type: 'TaskReturnedToPending'; taskId: string; vehicleId: string }
  /** 車両からの進捗で、タスクが終わった（車両が空いたかもしれないので、自動割り当てをやり直す） */
  | { type: 'TaskFinishedByVehicle'; taskId: string; vehicleId: string }
  /** 車両から進捗が届いた（画面の進捗バー。DB に書く前に、毎回知らせる） */
  | { type: 'TaskProgressReported'; taskId: string; vehicleId: string; status: TaskStatus; phase: TaskPhase | null; progress: number | null; message: string };

export interface DispatchEventPublisher {
  publish(events: readonly DispatchEvent[]): void;
}
