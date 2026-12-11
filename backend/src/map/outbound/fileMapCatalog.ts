// map/outbound/fileMapCatalog.ts
// 画面で示せる地図の一覧を、地図のファイル（maps/<地図名>.yaml と maps/<地図名>.pgm）から作る（SETTINGS-119）。
// 画面（frontend の shared/store/map.ts）も同じフォルダの *.yaml と *.pgm をビルド時に読み、両方そろった地図だけを示す。同じ決まりで数える。
// 地図を足したら、ここも読み直す（毎回フォルダを見る。ファイルは十数個なので軽い）
import fs from 'fs';
import path from 'path';
import { isMapId } from '@ve-con/domain';

export class FileMapCatalog {
  constructor(private readonly mapsDir: string) {}

  /** その地図の設定（.yaml）と画像（.pgm）が、両方そろっているか */
  has(mapId: string): boolean {
    if (!isMapId(mapId)) return false; // 地図の名前の形でなければ、ファイルの場所に使わない
    return fs.existsSync(path.join(this.mapsDir, `${mapId}.yaml`)) && fs.existsSync(path.join(this.mapsDir, `${mapId}.pgm`));
  }
}
