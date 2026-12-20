// fleet-monitoring/application/events.ts
// 車両の状態監視のドメインイベント。ユースケースは画面に直接知らせず、イベントを publish する。
// 画面への知らせ（写しの更新 → 記録）の順番を今のまま保つため、ユースケースが途中で publish する（publisher をポートとして受け取る。docs/architecture.md の 12.3）。
// 購読者は main/fleetMonitoring.ts（画面への知らせ）と main/dispatch.ts（車両の状態が変わったら自動割り当てをやり直す）でつなぐ
import type { WrittenVehicleLog } from './ports';

/** 画面に知らせる、写しの変わったところ（送った項目だけ画面が書き換える） */
export interface VehicleCopyChange {
  id: string;
  name?: string;
  status?: string;
  batteryLevel?: number | null;
  currentX?: number | null;
  currentY?: number | null;
  currentTheta?: number | null;
  currentMapId?: string | null;
  cameraUrl?: string | null;
  camera2Url?: string | null;
  /** 定期報告のうち DB に保存しない項目（速度・自己位置の確かさなど。入口が形を確かめたもの） */
  telemetry?: Record<string, unknown>;
}

export type FleetEvent =
  /** 写しが変わった（画面の車両の表示を書き換える） */
  | { type: 'VehicleCopyChanged'; change: VehicleCopyChange }
  /** 定期報告で車両の状態が変わった（空いた車両があるかもしれないので、自動割り当てをやり直す） */
  | { type: 'VehicleStatusReported'; vehicleId: string }
  /** 車両を登録した・削除した（画面は車両の一覧を取り直す） */
  | { type: 'VehiclesChanged' }
  /** 車両から地図の切り替えの失敗が届いた（ログインしている管理者のベルに出す。MAP-089）。mapId は切り替えようとした地図（届かなければ null） */
  | { type: 'MapSwitchFailed'; vehicleId: string; mapId: string | null }
  /** 車両の記録を書いた（画面に新着として知らせる） */
  | { type: 'VehicleLogWritten'; log: WrittenVehicleLog }
  /** Nav2 が計画した経路（DB には保存せず、画面に流すだけ） */
  | { type: 'VehiclePathReported'; vehicleId: string; points: { x: number; y: number }[]; goal: { x: number; y: number } | null }
  /** 障害物までの距離（DB には保存せず、画面に流すだけ） */
  | { type: 'VehicleClearanceReported'; vehicleId: string; scan8: (number | null)[]; usFront?: number | null };

export interface FleetEventPublisher {
  publish(events: readonly FleetEvent[]): void;
}
