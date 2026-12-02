// dispatch/outbound/otherContexts.ts
// ほかのコンテキストが持っているものを、運行管理のポートの形で読む口。
//   - VehicleConditions … 手動操縦中（遠隔操作）、解除が必要な緊急停止（安全）、タスクでない移動の途中（車両の状態監視）
//   - Waypoints … 地点名 → 座標（地図）
// 安全・状態監視・遠隔操作の問い合わせ口は main/dispatch.ts から関数で渡す（運行管理から、そのコンテキストを import しない）
import type { VehicleConditions, Waypoints } from '../application/ports';
import { waypointService } from '../../map/waypointService';

export function makeVehicleConditions(q: {
  isManualDriving: (vehicleId: string) => boolean;
  hasLatchedEmergency: (vehicleId: string) => boolean;
  /** やりかけの移動があるか（まだ分からなければ null） */
  pendingMove: (vehicleId: string) => boolean | null;
}): VehicleConditions {
  return {
    isManualDriving: q.isManualDriving,
    hasLatchedEmergency: q.hasLatchedEmergency,
    // まだ分からない（telemetry を受け取っていない）ときは、移動中とはみなさない（今までと同じ）
    isMoving: (id) => q.pendingMove(id) === true,
  };
}

export const waypoints: Waypoints = {
  find: (mapId, name) => waypointService.find(mapId, name),
};
