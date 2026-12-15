// 地図ごとの地点（spec/map/active-map.feature の MAP-041）。
// その地図のための地点のファイルが無ければ、共通の地点のファイル（config/waypoints.yaml）があっても、地図に地点を示さない
import { describe, expect, test } from 'vitest';
import { mapApi } from './map';

describe('地図に示す地点', () => {
  test('MAP-041 demo_map のための地点のファイルは無いので、共通の地点のファイルに地点があっても、地図には地点を1つも示さない', () => {
    expect(mapApi('demo_map').waypoints).toEqual([]);
    expect(mapApi('demo_map').wpByName('Dock-A')).toBeUndefined();
  });

  test('その地図のための地点のファイルがあれば、その地点を示す', () => {
    expect(mapApi('classroom').waypoints.map((w) => w.name)).toContain('Home');
  });

  test('運行管理システムが DB に持つ地点に入れ替えたら、それを示す（管理者が地点を足した地図）', () => {
    const api = mapApi('demo_map');
    api.setWaypoints([{ name: 'Dock-C', x: 1, y: 2, thetaDeg: 0, aliases: [], charger: false }]);
    expect(api.waypoints.map((w) => w.name)).toEqual(['Dock-C']);
    api.setWaypoints([]);
  });
});
