// map の単体テスト（地図の名前・地点の読み方と引き方）
import { expect, test } from 'vitest';
import { isMapId } from './mapId.js';
import { findWaypoint, readWaypoints } from './waypoints.js';

test('地図の名前は英数字・「_」「-」の1〜64文字', () => {
  expect(isMapId('warehouse_a-1')).toBe(true);
  expect(isMapId('')).toBe(false);
  expect(isMapId('a/b')).toBe(false);
  expect(isMapId('a'.repeat(65))).toBe(false);
});

test('地点ファイルの中身から、名前と数の座標があるものだけを読む', () => {
  const list = readWaypoints({
    waypoints: [{ name: 'Dock-A', x: '1.5', y: 2, aliases: ['A', 3], charger: 1 }, { name: 'bad', x: 'x', y: 0 }, { x: 1, y: 1 }, null],
  });
  expect(list).toEqual([{ name: 'Dock-A', x: 1.5, y: 2, thetaDeg: 0, aliases: ['A', '3'], charger: true }]);
  expect(readWaypoints(null)).toEqual([]);
  expect(readWaypoints({ waypoints: 'no' })).toEqual([]);
});

test('地点名か別名で引く（前後の空白を取り、大文字・小文字は区別しない）', () => {
  const list = readWaypoints({ waypoints: [{ name: 'Dock-A', x: 0, y: 0, aliases: ['Gate'] }] });
  expect(findWaypoint(list, ' dock-a ')?.name).toBe('Dock-A');
  expect(findWaypoint(list, 'GATE')?.name).toBe('Dock-A');
  expect(findWaypoint(list, '')).toBeNull();
  expect(findWaypoint(list, null)).toBeNull();
  expect(findWaypoint(list, 'none')).toBeNull();
});
