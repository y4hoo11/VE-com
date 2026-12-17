// 地図ごとの地点（spec/map/active-map.feature の MAP-041）。
// その地図のための地点のファイルが無ければ、地図に地点を示さない（画面は地図ごとのファイルしか読まないので、共通の地点のファイルは読みようがない）
import { describe, expect, test } from 'vitest';
import { mapApi } from './map';

describe('地図に示す地点', () => {
  test('MAP-041 admin_b1 のための地点のファイルは無いので、地図には地点を1つも示さない', () => {
    expect(mapApi('admin_b1').waypoints).toEqual([]);
    expect(mapApi('admin_b1').wpByName('Dock-A')).toBeUndefined();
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
