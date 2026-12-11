// 地点を直すユースケースの単体テスト（ポートを偽物にする）。
// まだ一度も直していない地図を初めて直すときに、その地図専用の地点のファイルから写すことと、地図が無いときだけをここで確かめる。
// ほかはシナリオのテスト（test/scenarios/map/waypoint-editing.test.ts）
import { describe, expect, test } from 'vitest';
import { buildOccupancyGrid, type Waypoint } from '@ve-con/domain';
import type { WaypointBook, WaypointChangeInput, WaypointStore } from './ports';
import { makeWaypointEditing } from './waypointEditing';

/** 10x10 マス・1マス 0.5 m・原点 (0, 0)。壁なし */
function openGrid() {
  const header = Uint8Array.from('P5 10 10 255\n', (c) => c.charCodeAt(0));
  const bytes = new Uint8Array(header.length + 100).fill(254);
  bytes.set(header);
  return buildOccupancyGrid({ resolution: 0.5, origin: [0, 0, 0] }, bytes);
}

function memoryStore() {
  const books = new Map<string, WaypointBook>();
  const writes: { change: WaypointChangeInput; imported: Waypoint[] }[] = [];
  const store: WaypointStore = {
    readAll: async () => [...books.values()],
    write: async (mapId, expected, change, imported) => {
      writes.push({ change, imported });
      const book = books.get(mapId) ?? { mapId, revision: 0, waypoints: imported };
      if (book.revision !== expected) return { kind: 'stale' };
      const waypoints = book.waypoints.filter((w) => w.name !== change.name);
      if (change.after) waypoints.push(change.after);
      const next = { mapId, revision: book.revision + 1, waypoints };
      books.set(mapId, next);
      return { kind: 'done', book: next };
    },
  };
  return { store, writes };
}

const fileHome: Waypoint = { name: 'Home', x: 1, y: 1, thetaDeg: 0, aliases: ['home', '充電'], charger: true };
const by = { userId: 'u1', name: 'kanri_a' };

function setup() {
  const { store, writes } = memoryStore();
  const sent: WaypointBook[] = [];
  const editing = makeWaypointEditing({
    store,
    files: { list: (m) => (m === 'own' || m === 'shared' ? [fileHome] : []), listOwn: (m) => (m === 'own' ? [fileHome] : []) },
    grids: { grid: (m) => (m === 'nomap' ? null : openGrid()) },
    publisher: { publish: (b) => sent.push(b) },
    notifier: { changed: () => {} },
    activeMapId: async () => 'own',
    openTasks: { list: async () => [] },
  });
  return { editing, writes, sent };
}

describe('まだ一度も直していない地図', () => {
  test('その地図専用の地点のファイルの中身を版 0 で見せ、初めて直すときに写す（名前と大文字・小文字だけ違う別名は外す。MAP-061）', async () => {
    const { editing, writes, sent } = setup();
    const cleaned = { ...fileHome, aliases: ['充電'] };
    expect(editing.list('own')).toEqual({ mapId: 'own', revision: 0, waypoints: [cleaned] });
    const dock = { name: 'Dock-C', x: 3, y: 3, thetaDeg: 0, aliases: [], charger: false };
    const r = await editing.add(by, 'own', { revision: 0, waypoint: dock });
    expect(r).toEqual({ kind: 'done', book: { mapId: 'own', revision: 1, waypoints: [cleaned, dock] } });
    expect(writes[0].imported).toEqual([cleaned]);
    expect(sent.map((b) => b.revision)).toEqual([1]);
    // 写したあとは DB の中身で引く（別名「home」ではもう引けない）
    expect(editing.source.list('own').map((w) => w.name)).toEqual(['Home', 'Dock-C']);
    expect(editing.source.list('own')[0].aliases).toEqual(['充電']);
  });

  test('その地図専用のファイルが無ければ、共通のファイルは写さず、地点は無いものとする（MAP-021）', async () => {
    const { editing } = setup();
    expect(editing.list('shared')?.waypoints).toEqual([]);
  });
});

test('地図が無ければ、見せず、直すのも断る', async () => {
  const { editing } = setup();
  expect(editing.list('nomap')).toBeNull();
  expect(await editing.add(by, 'nomap', { revision: 0, waypoint: { name: 'A', x: 1, y: 1 } })).toEqual({ kind: 'refused', refusal: 'MAP_NOT_FOUND' });
});

test('使用していない地図では、タスクが使っているかを見ない（MAP-047）', async () => {
  const { store } = memoryStore();
  const editing = makeWaypointEditing({
    store,
    files: { list: () => [fileHome], listOwn: () => [fileHome] },
    grids: { grid: () => openGrid() },
    publisher: { publish: () => {} },
    notifier: { changed: () => {} },
    activeMapId: async () => 'other',
    openTasks: { list: async () => [{ id: 't', title: 'タスクX', startLocation: 'Home', targetLocation: null }] },
  });
  expect((await editing.remove(by, 'm', 'Home', 0)).kind).toBe('done');
});
