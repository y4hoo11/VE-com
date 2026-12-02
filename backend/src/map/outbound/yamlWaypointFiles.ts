// map/outbound/yamlWaypointFiles.ts
// 地点のファイルを読む（WaypointSource の実装。前は map/waypointService.ts）。
// 地点は ROS の mission_manager と同じファイルを読む：config/waypoints/<地図名>.yaml、無ければ共通の config/waypoints.yaml。
// ファイルが書き換わっていたら読み直す（サーバーを再起動しなくてよいように）。中身から地点を作るルールは domain の map/waypoints.ts
import fs from 'fs';
import path from 'path';
import { parse } from 'yaml';
import { readWaypoints, type Waypoint } from '@ve-con/domain';
import type { WaypointSource } from '../application/ports';

// 既定は monorepo の中の agv_navigation/config（src/map/outbound でも dist/map/outbound でも 4 つ上がリポジトリのルート）。
// バックエンドを別の場所で動かすときは WAYPOINTS_DIR で変える
export const DEFAULT_WAYPOINTS_DIR = path.resolve(__dirname, '../../../../edge_ai/ros2_ws/src/agv_navigation/config');

type Cache = { file: string; mtimeMs: number; items: Waypoint[] };

export class YamlWaypointFiles implements WaypointSource {
  private cache = new Map<string, Cache>();

  constructor(private readonly configDir: string) {}

  /** その地図で使う地点ファイル（無ければ null） */
  private fileFor(mapId: string): string | null {
    const perMap = path.join(this.configDir, 'waypoints', `${mapId}.yaml`);
    if (fs.existsSync(perMap)) return perMap;
    const common = path.join(this.configDir, 'waypoints.yaml');
    return fs.existsSync(common) ? common : null;
  }

  list(mapId: string): Waypoint[] {
    const file = this.fileFor(mapId);
    if (!file) {
      this.cache.delete(mapId);
      return [];
    }
    try {
      const mtimeMs = fs.statSync(file).mtimeMs;
      const hit = this.cache.get(mapId);
      if (hit && hit.file === file && hit.mtimeMs === mtimeMs) return hit.items;
      const items = readWaypoints(parse(fs.readFileSync(file, 'utf-8')));
      this.cache.set(mapId, { file, mtimeMs, items });
      console.log(`[地点] 地図 ${mapId}: ${items.length} 件を読み込みました（${file}）`);
      return items;
    } catch (e) {
      console.error(`[地点] ${file} を読めませんでした:`, e);
      return this.cache.get(mapId)?.items ?? [];
    }
  }
}
