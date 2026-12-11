// map/outbound/fileMapGrids.ts
// 地図のマスを、地図の設定（maps/<地図名>.yaml）と画像（maps/<地図名>.pgm）から作る（MapGrids の実装）。
// 地図は ROS の agv_navigation/maps と同じファイルを読む。書き換わっていたら読み直す。中身からマスを作るルールは domain の map/occupancyGrid.ts
import fs from 'fs';
import path from 'path';
import { parse } from 'yaml';
import { buildOccupancyGrid, isMapId, type MapConfig, type OccupancyGrid } from '@ve-con/domain';
import type { MapGrids } from '../application/ports';
import { log } from '../log';

// 既定は monorepo の中の agv_navigation/maps（src/map/outbound でも dist/map/outbound でも 4 つ上がリポジトリのルート）。
// バックエンドを別の場所で動かすときは MAPS_DIR で変える
export const DEFAULT_MAPS_DIR = path.resolve(__dirname, '../../../../edge_ai/ros2_ws/src/agv_navigation/maps');

type Cache = { stamp: string; grid: OccupancyGrid };

export class FileMapGrids implements MapGrids {
  private cache = new Map<string, Cache>();

  constructor(private readonly mapsDir: string) {}

  grid(mapId: string): OccupancyGrid | null {
    if (!isMapId(mapId)) return null; // 地図の名前の形でなければ、ファイルの場所に使わない
    const yamlFile = path.join(this.mapsDir, `${mapId}.yaml`);
    if (!fs.existsSync(yamlFile)) return null;
    try {
      const config = parse(fs.readFileSync(yamlFile, 'utf-8')) as MapConfig & { image?: string };
      const pgmFile = path.join(this.mapsDir, path.basename(config.image ?? `${mapId}.pgm`));
      const stamp = `${fs.statSync(yamlFile).mtimeMs}:${fs.statSync(pgmFile).mtimeMs}`;
      const hit = this.cache.get(mapId);
      if (hit && hit.stamp === stamp) return hit.grid;
      const grid = buildOccupancyGrid(config, new Uint8Array(fs.readFileSync(pgmFile)));
      this.cache.set(mapId, { stamp, grid });
      return grid;
    } catch (err) {
      log.error({ event: 'MAP_FILE_UNREADABLE', msg: `地図 ${mapId} のファイルを読めなかった`, err, detail: { mapId } });
      return null;
    }
  }
}
