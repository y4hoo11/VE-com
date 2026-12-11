// 地点を足す・直すときの決まり（spec/map/waypoint-editing.feature）
import { describe, expect, test } from 'vitest';
import { CELL_FREE, CELL_OCCUPIED, CELL_UNKNOWN, type OccupancyGrid } from './occupancyGrid.js';
import { blockedByTasks, checkWaypoint, cleanImportedWaypoints } from './waypointRules.js';
import type { Waypoint } from './waypoints.js';

// 10 m × 10 m・1マス 0.05 m の地図。x 0〜0.05 は壁（壁の端は x 0.05）、x 9 より右は分からない場所
const grid: OccupancyGrid = (() => {
  const cols = 200;
  const rows = 200;
  const cells = new Uint8Array(cols * rows).fill(CELL_FREE);
  for (let r = 0; r < rows; r++) {
    cells[r * cols] = CELL_OCCUPIED;
    for (let c = 180; c < cols; c++) cells[r * cols + c] = CELL_UNKNOWN;
  }
  return { resolution: 0.05, originX: 0, originY: 0, cols, rows, cells };
})();

const home: Waypoint = { name: 'Home', x: 2, y: 2, thetaDeg: 0, aliases: ['充電ステーション'], charger: true };
const dockA: Waypoint = { name: 'Dock-A', x: 3, y: 3, thetaDeg: 90, aliases: ['入荷口A'], charger: false };
const at = { x: 5, y: 5 };

describe('MAP-048・049・056: 足す地点の名前・別名', () => {
  test.each([
    [{ name: '' }, { refusal: 'NAME_REQUIRED' }],
    [{ name: '   ' }, { refusal: 'NAME_REQUIRED' }],
    [{ name: 'D'.repeat(65) }, { refusal: 'NAME_TOO_LONG' }],
    [{ name: 'Dock-C', aliases: ['別'.repeat(65)] }, { refusal: 'NAME_TOO_LONG' }],
    [{ name: 'dock-a' }, { refusal: 'DUPLICATE_OTHER', word: 'dock-a', owner: 'Dock-A' }],
    [{ name: 'Dock-C', aliases: ['入荷口A'] }, { refusal: 'DUPLICATE_OTHER', word: '入荷口A', owner: 'Dock-A' }],
    [{ name: 'Dock-C', aliases: ['dock-c'] }, { refusal: 'DUPLICATE_SELF', word: 'dock-c' }],
    [{ name: 'Dock-C', aliases: ['C口', 'c口'] }, { refusal: 'DUPLICATE_SELF', word: 'c口' }],
  ])('%j は断る', (input, want) => {
    expect(checkWaypoint({ ...at, ...input }, grid, [home, dockA], null)).toEqual({ ok: false, ...want });
  });

  test('前後の空白を除いてちょうど 64 文字なら受け付け、空白を取る', () => {
    const r = checkWaypoint({ ...at, name: ` ${'D'.repeat(64)} `, aliases: ['別'.repeat(64)] }, grid, [home, dockA], null);
    expect(r).toEqual({ ok: true, waypoint: { name: 'D'.repeat(64), ...at, thetaDeg: 0, aliases: ['別'.repeat(64)], charger: false } });
  });

  test('向きを決めなければ 0 度', () => {
    const r = checkWaypoint({ ...at, name: 'Dock-C' }, grid, [home, dockA], null);
    expect(r.ok && r.waypoint.thetaDeg).toBe(0);
  });
});

describe('MAP-061: 直すときの名前・別名の重なり', () => {
  const others = [home];
  test.each([
    [{ name: 'home', aliases: ['入荷口A'] }, { refusal: 'DUPLICATE_OTHER', word: 'home', owner: 'Home' }],
    [{ name: 'Dock-A', aliases: ['入荷口A', '充電ステーション'] }, { refusal: 'DUPLICATE_OTHER', word: '充電ステーション', owner: 'Home' }],
    [{ name: 'Dock-A', aliases: ['入荷口A', 'DOCK-A'] }, { refusal: 'DUPLICATE_SELF', word: 'DOCK-A' }],
    [{ name: '入荷口a', aliases: ['入荷口A'] }, { refusal: 'DUPLICATE_SELF', word: '入荷口a' }],
  ])('%j は断る', (input, want) => {
    expect(checkWaypoint({ ...at, ...input }, grid, others, dockA)).toEqual({ ok: false, ...want });
  });
});

describe('MAP-050: 地点の位置', () => {
  test.each([
    [{ x: 11, y: 5 }, 'OUTSIDE_MAP'],
    [{ x: 0.15, y: 5 }, 'TOO_CLOSE_TO_WALL'],
    [{ x: 0.03, y: 5 }, 'TOO_CLOSE_TO_WALL'],
    [{ x: 9.5, y: 5 }, 'UNKNOWN_AREA'],
    [{ x: 'a', y: 5 }, 'INVALID_POSITION'],
  ])('%j は %s', (pos, refusal) => {
    expect(checkWaypoint({ name: 'Dock-C', ...pos }, grid, [], null)).toEqual({ ok: false, refusal });
  });
  test('壁の端からちょうど 0.15 m なら受け付ける', () => {
    expect(checkWaypoint({ name: 'Dock-C', x: 0.2, y: 5 }, grid, [], null).ok).toBe(true);
  });
  test('向きが -180〜180 度の外なら断る', () => {
    expect(checkWaypoint({ name: 'Dock-C', ...at, thetaDeg: 181 }, grid, [], null)).toEqual({ ok: false, refusal: 'INVALID_THETA' });
  });
});

describe('MAP-047・060: 未完了のタスクが使っている地点', () => {
  test.each<[string, Waypoint | null, string[], boolean]>([
    ['消す', null, ['Dock-A'], true],
    ['動かす', { ...dockA, x: 4 }, ['Dock-A'], true],
    ['向きを変える', { ...dockA, thetaDeg: 0 }, ['Dock-A'], true],
    ['名前を変える', { ...dockA, name: 'Dock-A1' }, ['Dock-A'], true],
    ['使われている別名を外す', { ...dockA, aliases: [] }, ['入荷口A'], true],
    ['使われている別名を変える', { ...dockA, aliases: ['入荷口A1'] }, ['入荷口A'], true],
    ['別名を足す', { ...dockA, aliases: ['入荷口A', 'A口'] }, ['Dock-A'], false],
    ['使われていない別名を外す', { ...dockA, aliases: [] }, ['Dock-A'], false],
    ['充電の印を付ける', { ...dockA, charger: true }, ['Dock-A'], false],
    ['どのタスクも使っていなければ消せる', null, [], false],
  ])('%s', (_, after, used, want) => {
    expect(blockedByTasks(dockA, after, used)).toBe(want);
  });
});

test('MAP-061: 地点のファイルから写すとき、名前と大文字・小文字だけ違う別名と、重なる別名を外す', () => {
  const list = cleanImportedWaypoints([
    { ...home, aliases: ['home', '充電ステーション'] },
    { ...dockA, aliases: ['DockA', '入荷口A', '充電ステーション', 'HOME'] },
  ]);
  expect(list.map((w) => w.aliases)).toEqual([['充電ステーション'], ['DockA', '入荷口A']]);
});
