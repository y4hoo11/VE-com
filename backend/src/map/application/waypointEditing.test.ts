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
  const store: WaypointStore & { readAll: () => Promise<WaypointBook[]> } = {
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
  return { store, writes, books };
}

const fileHome: Waypoint = { name: 'Home', x: 1, y: 1, thetaDeg: 0, aliases: ['home', '充電'], charger: true };
const by = { userId: 'u1', name: 'kanri_a' };

function setup() {
  const { store, writes, books } = memoryStore();
  const sent: WaypointBook[] = [];
  const editing = makeWaypointEditing({
    store,
    files: { list: (m) => (m === 'own' ? [fileHome] : []) },
    grids: { grid: (m) => (m === 'nomap' ? null : openGrid()) },
    publisher: { publish: (b) => sent.push(b) },
    notifier: { changed: () => {} },
    activeMapId: async () => 'own',
    openTasks: { list: async () => [] },
  });
  return { editing, writes, sent, store, books };
}

describe('まだ一度も直していない地図', () => {
  test('その地図のための地点のファイルの中身を版 0 で見せ、初めて直すときに写す（名前と大文字・小文字だけ違う別名は外す。MAP-061）', async () => {
    const { editing, writes, sent } = setup();
    const cleaned = { ...fileHome, aliases: ['充電'] };
    expect((await editing.list('own'))).toEqual({ mapId: 'own', revision: 0, waypoints: [cleaned] });
    const dock = { name: 'Dock-C', x: 3, y: 3, thetaDeg: 0, aliases: [], charger: false };
    const r = await editing.add(by, 'own', { revision: 0, waypoint: dock });
    expect(r).toEqual({ kind: 'done', book: { mapId: 'own', revision: 1, waypoints: [cleaned, dock] } });
    expect(writes[0].imported).toEqual([cleaned]);
    expect(sent.map((b) => b.revision)).toEqual([1]);
    // 写したあとは DB の中身で引く（別名「home」ではもう引けない）
    expect(editing.source.list('own').map((w) => w.name)).toEqual(['Home', 'Dock-C']);
    expect(editing.source.list('own')[0].aliases).toEqual(['充電']);
  });

  test('その地図のための地点のファイルが無ければ、地点は無いものとする（MAP-021。共通のファイルを使わないことは yamlWaypointFiles.test.ts）', async () => {
    const { editing } = setup();
    expect((await editing.list('nofile'))?.waypoints).toEqual([]);
  });
});

test('地図が無ければ、見せず、直すのも断る', async () => {
  const { editing } = setup();
  expect((await editing.list('nomap'))).toBeNull();
  expect(await editing.add(by, 'nomap', { revision: 0, waypoint: { name: 'A', x: 1, y: 1 } })).toEqual({ kind: 'refused', refusal: 'MAP_NOT_FOUND' });
});

test('使用していない地図では、タスクが使っているかを見ない（MAP-047）', async () => {
  const { store } = memoryStore();
  const editing = makeWaypointEditing({
    store,
    files: { list: () => [fileHome] },
    grids: { grid: () => openGrid() },
    publisher: { publish: () => {} },
    notifier: { changed: () => {} },
    activeMapId: async () => 'other',
    openTasks: { list: async () => [{ id: 't', title: 'タスクX', startLocation: 'Home', targetLocation: null }] },
  });
  expect((await editing.remove(by, 'm', 'Home', 0)).kind).toBe('done');
});

describe('DB の地点の読み直し（MAP-103〜105）', () => {
  const dbHome: Waypoint = { ...fileHome, x: 2, aliases: ['充電'] };
  const dock: Waypoint = { name: 'Dock-C', x: 3, y: 3, thetaDeg: 0, aliases: [], charger: false };

  test('起動のときに読めなければ地点のファイルの地点を使い、読めたら DB の地点に入れ替える（MAP-103）', async () => {
    const { editing, store, books } = setup();
    books.set('own', { mapId: 'own', revision: 3, waypoints: [dbHome] });
    const readAll = store.readAll;
    store.readAll = async () => {
      throw new Error('DB につながらない');
    };
    await expect(editing.load()).rejects.toThrow('DB につながらない');
    expect(editing.isLoaded()).toBe(false);
    expect(editing.source.list('own')[0].x).toBe(1);
    store.readAll = readAll;
    await editing.load();
    expect(editing.isLoaded()).toBe(true);
    expect(editing.source.list('own')).toEqual([dbHome]);
  });

  test('読み直しに失敗しても、覚えている地点は失わない', async () => {
    const { editing, store, books } = setup();
    books.set('own', { mapId: 'own', revision: 3, waypoints: [dbHome] });
    await editing.load();
    store.readAll = async () => {
      throw new Error('DB につながらない');
    };
    await expect(editing.load()).rejects.toThrow();
    expect(editing.source.list('own')).toEqual([dbHome]);
    expect(await editing.list('own')).toEqual({ mapId: 'own', revision: 3, waypoints: [dbHome] });
  });

  test('まだ読めていなければ、地点を見る・直すときに先に読み直す（MAP-104）', async () => {
    const { editing, store, books } = setup();
    books.set('own', { mapId: 'own', revision: 3, waypoints: [dbHome] });
    const readAll = store.readAll;
    store.readAll = async () => {
      throw new Error('DB につながらない');
    };
    await editing.load().catch(() => undefined);
    // 読めないあいだは、地点のファイルの地点を見せる
    expect((await editing.list('own'))?.revision).toBe(0);
    store.readAll = readAll;
    expect(await editing.list('own')).toEqual({ mapId: 'own', revision: 3, waypoints: [dbHome] });
  });

  test('まだ読めていなくても、直すときに先に読み直せば、DB の版で受け付ける（MAP-104）', async () => {
    const { editing, store, books } = setup();
    books.set('own', { mapId: 'own', revision: 3, waypoints: [dbHome] });
    const readAll = store.readAll;
    store.readAll = async () => {
      throw new Error('DB につながらない');
    };
    await editing.load().catch(() => undefined);
    store.readAll = readAll;
    const r = await editing.add(by, 'own', { revision: 3, waypoint: dock });
    expect(r).toEqual({ kind: 'done', book: { mapId: 'own', revision: 4, waypoints: [dbHome, dock] } });
  });

  test('読んでいるあいだに直した地図は、読んだ古い中身で上書きしない（MAP-105）', async () => {
    const { editing, store, books, sent } = setup();
    books.set('own', { mapId: 'own', revision: 3, waypoints: [dbHome] });
    await editing.load();
    // 読み直しが、直す前の中身を読んだところで止まっている
    const old = [...books.values()].map((b) => ({ ...b }));
    let finish!: () => void;
    store.readAll = () => new Promise((resolve) => (finish = () => resolve(old)));
    const reading = editing.load();
    await editing.add(by, 'own', { revision: 3, waypoint: dock });
    finish();
    await reading;
    expect(editing.source.list('own')).toEqual([dbHome, dock]);
    editing.publishAll();
    expect(sent.at(-1)).toEqual({ mapId: 'own', revision: 4, waypoints: [dbHome, dock] });
  });

  test('DB から消えた地図は、読み直したら地点のファイルの地点に戻す（テストで DB を空にしたとき）', async () => {
    const { editing, books } = setup();
    books.set('own', { mapId: 'own', revision: 3, waypoints: [dbHome] });
    await editing.load();
    books.clear();
    await editing.load();
    expect((await editing.list('own'))?.revision).toBe(0);
  });
});
