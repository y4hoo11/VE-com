// 地図ごとの地点（spec/map/active-map.feature の MAP-041・090）。
// その地図のための地点のファイルが無ければ、地図に地点を示さない（画面は地図ごとのファイルしか読まないので、共通の地点のファイルは読みようがない）
import { afterEach, describe, expect, test } from 'vitest';
import { countOpenTasksAt, mapApi } from './map';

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

// MAP-090：入荷口は Dock-A の日本語の名前（画面に出す名前）、入荷口A は別名
describe('MAP-090 画面でも、地点名を、前後の空白を取り、大文字・小文字を区別せず、名前と別名で引く', () => {
  const api = mapApi('demo_map');
  const dockA = { name: 'Dock-A', x: 1, y: 2, thetaDeg: 0, aliases: ['入荷口', '入荷口A'], charger: false };

  // 落ちても、ほかのテストに Dock-A を残さない
  afterEach(() => api.setWaypoints([]));

  test.each(['dock-a', '　Dock-A　', ' Dock-A ', '入荷口A'])('出発地が「%s」なら Dock-A（入荷口）を引く', (location) => {
    api.setWaypoints([dockA]);
    expect(api.wpByName(location)).toMatchObject({ name: 'Dock-A', label: '入荷口' });
  });

  test.each(['dock-a', '　Dock-A　', '入荷口A'])('出発地が「%s」の未完了のタスクは、Dock-A を使うタスクに数える', (location) => {
    const tasks = [
      { status: 'PENDING', start: location, target: 'Dock-B' },
      { status: 'COMPLETED', start: location, target: 'Dock-B' }, // 終わったタスクは数えない
    ];
    expect(countOpenTasksAt(dockA, tasks)).toBe(1);
  });
});
