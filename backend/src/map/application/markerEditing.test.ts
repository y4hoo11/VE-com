// マーカーの位置を直すユースケースの単体テスト（ポートを偽物にする）。
// 本物の地図のファイルを足せない MAP-078 と、地図が無いときだけをここで確かめる。ほかはシナリオのテスト（test/scenarios/map/marker-editing.test.ts）
import { describe, expect, test } from 'vitest';
import { buildOccupancyGrid } from '@ve-con/domain';
import type { MarkerBook, MarkerStore } from './ports';
import { makeMarkerEditing } from './markerEditing';

/** 5x5 マス・1マス 0.1 m・原点 (0, 0)。左の列だけ壁 */
function smallGrid() {
  const header = Uint8Array.from('P5 5 5 255\n', (c) => c.charCodeAt(0));
  const pixels = new Uint8Array(25).fill(254);
  for (let row = 0; row < 5; row++) pixels[row * 5] = 0;
  const bytes = new Uint8Array(header.length + pixels.length);
  bytes.set(header);
  bytes.set(pixels, header.length);
  return buildOccupancyGrid({ resolution: 0.1, origin: [0, 0, 0] }, bytes);
}

function memoryStore(): MarkerStore {
  const books = new Map<string, MarkerBook>();
  return {
    read: async (mapId) => books.get(mapId) ?? { mapId, revision: 0, markers: [] },
    readAll: async () => [...books.values()],
    write: async (mapId, expected, change) => {
      const book = books.get(mapId) ?? { mapId, revision: 0, markers: [] };
      if (book.revision !== expected) return { kind: 'stale' };
      const markers = book.markers.filter((m) => m.id !== change.markerId);
      if (change.after) markers.push(change.after);
      const next = { mapId, revision: book.revision + 1, markers };
      books.set(mapId, next);
      return { kind: 'done', book: next };
    },
  };
}

function setup(maps: string[]) {
  const sent: MarkerBook[] = [];
  const editing = makeMarkerEditing({
    store: memoryStore(),
    grids: { grid: (mapId) => (maps.includes(mapId) ? smallGrid() : null) },
    publisher: { publish: (b) => sent.push(b) },
    notifier: { changed: () => undefined },
  });
  return { editing, sent };
}

const kanri = { userId: 'u1', name: 'kanri_a' };
const marker0 = { id: 0, mount: 'wall', x: 0.15, y: 0.25, heightM: 0.175, yawDeg: 90 };

describe('新しい地図', () => {
  test('MAP-078 新しい地図を足したら、その地図のマーカーの位置は空から始まり、管理者がすぐ登録できる', async () => {
    const { editing, sent } = setup(['warehouse_c']);
    expect(await editing.list('warehouse_c')).toEqual({ mapId: 'warehouse_c', revision: 0, markers: [] });
    const res = await editing.add(kanri, 'warehouse_c', { revision: 0, marker: marker0 });
    expect(res).toEqual({ kind: 'done', book: { mapId: 'warehouse_c', revision: 1, markers: [marker0] } });
    expect(sent.map((b) => b.mapId)).toEqual(['warehouse_c']);
  });

  test('地図が無ければ、見るのも直すのも「地図が見つかりません」にする', async () => {
    const { editing, sent } = setup([]);
    expect(await editing.list('nowhere')).toBeNull();
    expect(await editing.add(kanri, 'nowhere', { revision: 0, marker: marker0 })).toEqual({ kind: 'refused', reason: 'MAP_NOT_FOUND' });
    expect(sent).toEqual([]);
  });

  test('画面が読んだ版の番号が無い・古いなら、直さない', async () => {
    const { editing } = setup(['warehouse_c']);
    expect(await editing.add(kanri, 'warehouse_c', { marker: marker0 })).toEqual({ kind: 'refused', reason: 'STALE' });
    expect(await editing.add(kanri, 'warehouse_c', { revision: 3, marker: marker0 })).toEqual({ kind: 'refused', reason: 'STALE' });
  });
});
