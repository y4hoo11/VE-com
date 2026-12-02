// dispatch/application/events.ts
// ユースケースが返すドメインイベント。ユースケースは画面に直接知らせず、イベントを返す。
// 入口（inbound）が受け取って publish し、main/dispatch.ts で組み立てた購読者が画面に知らせる・自動割り当てをやり直す（docs/architecture.md の 11.1）
import type { VehicleStatus } from '@ve-con/domain';

export type DispatchEvent =
  /** タスクの一覧が変わった（画面は一覧を取り直す） */
  | { type: 'TasksChanged' }
  /** 車両の状態を変えた。emergencyReasonCleared … 緊急停止の理由を消したことも知らせるか */
  | { type: 'VehicleStatusChanged'; vehicleId: string; status: VehicleStatus; emergencyReasonCleared: boolean }
  /** 車両が空いた（自動割り当てを、見回りを待たずにやり直す） */
  | { type: 'VehicleFreed'; vehicleId: string };

export interface DispatchEventPublisher {
  publish(events: readonly DispatchEvent[]): void;
}
