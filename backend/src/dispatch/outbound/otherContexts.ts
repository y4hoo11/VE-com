// dispatch/outbound/otherContexts.ts
// ほかのコンテキストが持っているものを、運行管理のポートの形で読む口。
//   - VehicleConditions … 手動操縦中（遠隔操作）、解除が必要な緊急停止（安全）、タスクでない移動の途中（車両の状態監視）
//   - DispatchSettings … 自動割り当ての ON/OFF・電池のしきい値・使う地図・稼働時間帯（設定と承認）
//   - Waypoints … 地点名 → 座標（地図）
// 相手の問い合わせ口は main/dispatch.ts から関数で渡す（運行管理から、そのコンテキストを import しない）
import type { OperatingHours } from '@ve-con/domain';
import type { DispatchSettings, VehicleConditions, Waypoints } from '../application/ports';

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

export function makeDispatchSettings(q: {
  autoDispatchEnabled: () => Promise<boolean>;
  ops: () => Promise<{ battMin: number; battWarn: number }>;
  activeMapId: () => Promise<string>;
  operatingHours: () => Promise<OperatingHours>;
}): DispatchSettings {
  return {
    autoDispatchEnabled: q.autoDispatchEnabled,
    async batteryThresholds() {
      const { battMin, battWarn } = await q.ops();
      return { battMin, battWarn };
    },
    activeMapId: q.activeMapId,
    operatingHours: q.operatingHours,
  };
}

export function makeWaypoints(find: (mapId: string, name: string | null) => { x: number; y: number } | null): Waypoints {
  return { find };
}
