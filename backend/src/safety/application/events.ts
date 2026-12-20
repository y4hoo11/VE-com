// safety/application/events.ts
// 安全のドメインイベント。ユースケースは画面に直接知らせず、イベントを publish する。
// 画面への知らせ（緊急停止・解除・記録）の順番を今のまま保つため、ユースケースが途中で publish する（publisher をポートとして受け取る。docs/architecture.md の 12.3）。
// 購読者は main/safety.ts（画面への知らせ）と main/server.ts（ほかのコンテキスト：Web からの緊急停止で手動操縦を止める）でつなぐ
import type { WrittenVehicleLog } from './ports';

export type SafetyEvent =
  /** 車両から緊急停止が届き、異常停止中にした（画面に状態と原因を知らせる） */
  | { type: 'EmergencyReported'; vehicleId: string; reason: string; code: string | null; source: string | null }
  /** Web から緊急停止の命令を送った（手動操縦中なら、その操縦を止める） */
  | { type: 'EmergencyStopSent'; vehicleId: string }
  /** 緊急状態を解除し、待機中に戻した（画面は緊急停止の理由を消す） */
  | { type: 'EmergencyReleased'; vehicleId: string }
  /** 緊急停止の命令から 1000 ミリ秒たっても異常停止中にならない（画面の赤い帯と、管理者のベルに出す。FLEET-036）。undelivered は、届いていない車両の全部 */
  | { type: 'EstopUndelivered'; vehicleId: string; undelivered: string[] }
  /** 送り直していた緊急停止が届いた（帯とベルの知らせを消す。FLEET-037） */
  | { type: 'EstopDelivered'; vehicleId: string; undelivered: string[] }
  /** 車両の記録を書いた（画面に新着として知らせる） */
  | { type: 'VehicleLogWritten'; log: WrittenVehicleLog };

export interface SafetyEventPublisher {
  publish(events: readonly SafetyEvent[]): void;
}
