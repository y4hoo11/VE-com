// map/application/markerEditing.ts
// 管理者が、地図の画面でマーカーの位置を足し・直し・消す（spec/map/marker-editing.feature の MAP-062〜078）。
//   - 直せるのは管理者だけ（役割の確かめは main/routes.ts。MAP-071）。サインは求めない（MAP-062）
//   - 値の決まりは domain の map/markerPositions.ts（MAP-069・070）
//   - 画面が読んだときの版の番号を受け取り、版が変わっていたら断る。別のマーカーを直していても断る（MAP-074）
//   - 直したら、記録に残し（store が同じトランザクションで）、画面に知らせ、その地図のマーカーの位置の一覧を全車両に送る（MAP-073）
//   - 消す前の確かめは画面がする（MAP-065・067）
import { checkMarkerPosition, sortMarkers, type MarkerPosition, type MarkerRefusal } from '@ve-con/domain';
import type { MapGrids, MarkerBook, MarkerChangeInput, MarkerNotifier, MarkerPublisher, MarkerStore } from './ports';

export type MarkerEditRefusal = MarkerRefusal | 'MAP_NOT_FOUND' | 'MARKER_NOT_FOUND' | 'STALE';

export type MarkerEditResult = { kind: 'done'; book: MarkerBook } | { kind: 'refused'; reason: MarkerEditRefusal; markerId?: number };

export interface Editor {
  userId: string;
  name: string;
}

const isRevision = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0;

export function makeMarkerEditing(deps: { store: MarkerStore; grids: MapGrids; publisher: MarkerPublisher; notifier: MarkerNotifier }) {
  const { store, grids, publisher, notifier } = deps;

  /** 版を確かめて書き、知らせて送る */
  async function commit(mapId: string, revision: number, change: MarkerChangeInput): Promise<MarkerEditResult> {
    const written = await store.write(mapId, revision, change);
    if (written.kind === 'stale') return { kind: 'refused', reason: 'STALE' };
    notifier.changed({ mapId, action: change.action, markerId: change.markerId, revision: written.book.revision, byUserId: change.by.userId, byName: change.by.name });
    publisher.publish(written.book);
    return { kind: 'done', book: written.book };
  }

  /** 地図があり、画面が読んだ版が今の版と同じなら、今のマーカーの位置を返す */
  async function current(mapId: string, revision: unknown): Promise<{ book: MarkerBook } | { refused: MarkerEditRefusal }> {
    if (!grids.grid(mapId)) return { refused: 'MAP_NOT_FOUND' };
    const book = await store.read(mapId);
    if (!isRevision(revision) || revision !== book.revision) return { refused: 'STALE' };
    return { book };
  }

  return {
    /** その地図のマーカーの位置（だれでも見られる。MAP-072） */
    async list(mapId: string): Promise<MarkerBook | null> {
      if (!grids.grid(mapId)) return null;
      const book = await store.read(mapId);
      return { ...book, markers: sortMarkers(book.markers) };
    },

    /** 足す（MAP-062・063・068・069・070・078） */
    async add(by: Editor, mapId: string, body: { revision?: unknown; marker?: unknown }): Promise<MarkerEditResult> {
      const now = await current(mapId, body.revision);
      if ('refused' in now) return { kind: 'refused', reason: now.refused };
      const input = (body.marker ?? {}) as Record<string, unknown>;
      const checked = checkMarkerPosition(input, grids.grid(mapId)!, now.book.markers.map((m) => m.id));
      if (!checked.ok) return { kind: 'refused', reason: checked.refusal, markerId: checked.id };
      return commit(mapId, now.book.revision, { action: 'ADD', markerId: checked.marker.id, before: null, after: checked.marker, by });
    },

    /** 直す（位置・高さ・向き・貼り方。番号は変えない。MAP-064） */
    async update(by: Editor, mapId: string, markerId: number, body: { revision?: unknown; marker?: unknown }): Promise<MarkerEditResult> {
      const now = await current(mapId, body.revision);
      if ('refused' in now) return { kind: 'refused', reason: now.refused };
      const before = now.book.markers.find((m) => m.id === markerId);
      if (!before) return { kind: 'refused', reason: 'MARKER_NOT_FOUND', markerId };
      const input = { ...((body.marker ?? {}) as Record<string, unknown>), id: markerId };
      const others = now.book.markers.filter((m) => m.id !== markerId).map((m) => m.id);
      const checked = checkMarkerPosition(input, grids.grid(mapId)!, others);
      if (!checked.ok) return { kind: 'refused', reason: checked.refusal, markerId: checked.id };
      return commit(mapId, now.book.revision, { action: 'UPDATE', markerId, before, after: checked.marker, by });
    },

    /** 消す（確かめは画面がしたあと。MAP-066） */
    async remove(by: Editor, mapId: string, markerId: number, revision: unknown): Promise<MarkerEditResult> {
      const now = await current(mapId, revision);
      if ('refused' in now) return { kind: 'refused', reason: now.refused };
      const before: MarkerPosition | undefined = now.book.markers.find((m) => m.id === markerId);
      if (!before) return { kind: 'refused', reason: 'MARKER_NOT_FOUND', markerId };
      return commit(mapId, now.book.revision, { action: 'DELETE', markerId, before, after: null, by });
    },

    /** 一度でもマーカーの位置を持った地図すべてを、全車両に送り直す（車両との通信網につながるたび。MAP-073） */
    async publishAll(): Promise<void> {
      for (const book of await store.readAll()) publisher.publish({ ...book, markers: sortMarkers(book.markers) });
    },
  };
}

export type MarkerEditing = ReturnType<typeof makeMarkerEditing>;
