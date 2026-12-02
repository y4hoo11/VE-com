// map/application/waypointQueries.ts
// 地点の一覧と、地点名 → 座標（自動割り当てで「出発地まで何 m か」を出すのに運行管理が使う。main/dispatch.ts から関数で渡す）。
// 引き方のルールは domain（packages/domain/src/map/waypoints.ts）、ファイルの読み込みは出口（map/outbound/yamlWaypointFiles.ts）
import { findWaypoint, type Waypoint } from '@ve-con/domain';
import type { WaypointSource } from './ports';

export function makeWaypointQueries(source: WaypointSource) {
  return {
    list: (mapId: string): Waypoint[] => source.list(mapId),
    /** 地点名か別名で探す。見つからなければ null */
    find: (mapId: string, name: string | null | undefined): Waypoint | null => findWaypoint(source.list(mapId), name),
  };
}

export type WaypointQueries = ReturnType<typeof makeWaypointQueries>;
