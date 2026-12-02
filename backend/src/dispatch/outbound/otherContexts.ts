// dispatch/outbound/otherContexts.ts
// ほかのコンテキストが持っているものを、運行管理のポートの形で読む口。
//   - VehicleConditions … 手動操縦中（遠隔操作）、解除が必要な緊急停止（安全）、タスクでない移動の途中（車両の状態監視。今は shared/mqttService.ts）
//   - Waypoints … 地点名 → 座標（地図）
// どれもメモリの状態を読むだけ（docs/architecture.md の 11.1 の表）。そのコンテキストを層に分けたら、その問い合わせ口に替える
import type { VehicleConditions, Waypoints } from '../application/ports';
import { manualDriveService } from '../../remote-operation/manualDriveService';
import { emergencyState } from '../../safety/emergencyState';
import { mqttService } from '../../shared/mqttService';
import { waypointService } from '../../map/waypointService';

export const vehicleConditions: VehicleConditions = {
  isManualDriving: (id) => manualDriveService.isDriving(id),
  hasLatchedEmergency: (id) => emergencyState.hasLatched(id),
  // まだ分からない（telemetry を受け取っていない）ときは、移動中とはみなさない（今までと同じ）
  isMoving: (id) => mqttService.hasPendingMove(id) === true,
};

export const waypoints: Waypoints = {
  find: (mapId, name) => waypointService.find(mapId, name),
};
