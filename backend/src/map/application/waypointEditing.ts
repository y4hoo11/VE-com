// map/application/waypointEditing.ts
// 管理者が、地図の画面で地点を足し・直し・消す（spec/map/waypoint-editing.feature の MAP-043〜061）。
//   - 直せるのは管理者だけ（役割の確かめは main/routes.ts。MAP-051）。サインは求めない
//   - 地点は DB に持つ。まだ一度も直していない地図は、地点のファイルの中身を使い、初めて直すときに DB に写す（2026-12-11 に決めた）
//   - 地点を引くのは同期（運行管理の自動割り当てなど）なので、DB の中身はここで覚えておき、書いたら覚え直す
//   - 値の決まりは domain の map/waypointRules.ts（MAP-047・048・049・050・056・061）
//   - 画面が読んだときの版の番号を受け取り、版が変わっていたら断る。別の地点を直していても断る（MAP-057）
//   - 直したら、記録に残し（store が同じトランザクションで）、画面に知らせ、その地図の地点の一覧を全車両に送る（MAP-052）
//   - 消す前の確かめは画面がする（MAP-045・059）
import { blockedByTasks, checkWaypoint, cleanImportedWaypoints, usesWaypoint, type Waypoint, type WaypointRefusal } from '@ve-con/domain';
import type { MapGrids, OpenTaskLocations, WaypointBook, WaypointChangeInput, WaypointFiles, WaypointNotifier, WaypointPublisher, WaypointSource, WaypointStore } from './ports';

export type WaypointEditRefusal =
  | WaypointRefusal
  | { refusal: 'MAP_NOT_FOUND' }
  | { refusal: 'WAYPOINT_NOT_FOUND'; name: string }
  | { refusal: 'STALE' }
  | { refusal: 'USED_BY_TASKS'; tasks: { id: string; title: string }[] };

export type WaypointEditResult = { kind: 'done'; book: WaypointBook } | ({ kind: 'refused' } & WaypointEditRefusal);

export interface Editor {
  userId: string;
  name: string;
}

const isRevision = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0;
const sameName = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

export function makeWaypointEditing(deps: {
  store: WaypointStore;
  /** 地点のファイル（まだ DB に持っていない地図の地点） */
  files: WaypointFiles;
  grids: MapGrids;
  publisher: WaypointPublisher;
  notifier: WaypointNotifier;
  activeMapId: () => Promise<string>;
  openTasks: OpenTaskLocations;
}) {
  const { store, files, grids, publisher, notifier } = deps;
  /** DB に持っている地図の地点（load で読み、書いたら入れ替える） */
  const saved = new Map<string, WaypointBook>();

  /** 今の地点。DB に無ければ、その地図専用の地点のファイルから写したもの（版 0。共通のファイルは写さない。MAP-021） */
  function book(mapId: string): { book: WaypointBook; imported: Waypoint[] } {
    const hit = saved.get(mapId);
    if (hit) return { book: hit, imported: [] };
    const waypoints = cleanImportedWaypoints(files.listOwn(mapId));
    return { book: { mapId, revision: 0, waypoints }, imported: waypoints };
  }

  async function current(mapId: string, revision: unknown): Promise<{ book: WaypointBook; imported: Waypoint[] } | { refused: WaypointEditRefusal }> {
    if (!grids.grid(mapId)) return { refused: { refusal: 'MAP_NOT_FOUND' } };
    const now = book(mapId);
    if (!isRevision(revision) || revision !== now.book.revision) return { refused: { refusal: 'STALE' } };
    return now;
  }

  /** その地点を使っている未完了のタスク（使用する地図の地点だけで見る。MAP-047） */
  async function usingTasks(mapId: string, w: Waypoint) {
    if (mapId !== (await deps.activeMapId())) return [];
    return (await deps.openTasks.list()).filter((t) => usesWaypoint(w, t.startLocation) || usesWaypoint(w, t.targetLocation));
  }

  async function commit(mapId: string, now: { book: WaypointBook; imported: Waypoint[] }, change: WaypointChangeInput): Promise<WaypointEditResult> {
    const written = await store.write(mapId, now.book.revision, change, now.imported);
    if (written.kind === 'stale') return { kind: 'refused', refusal: 'STALE' };
    saved.set(mapId, written.book);
    notifier.changed({ mapId, action: change.action, name: change.name, newName: change.after?.name ?? null, revision: written.book.revision, byUserId: change.by.userId, byName: change.by.name });
    publisher.publish(written.book);
    return { kind: 'done', book: written.book };
  }

  return {
    /** DB に持っている地点を覚える（起動のとき） */
    async load(): Promise<void> {
      saved.clear();
      for (const b of await store.readAll()) saved.set(b.mapId, b);
    },

    /** 地点を引く口（運行管理・遠隔操作が同期で使う） */
    source: { list: (mapId: string): Waypoint[] => saved.get(mapId)?.waypoints ?? files.list(mapId) } satisfies WaypointSource,

    /** その地図の地点（だれでも見られる）。地図が無ければ null */
    list(mapId: string): WaypointBook | null {
      return grids.grid(mapId) ? book(mapId).book : null;
    },

    /** 足す（MAP-043・046・048・049・050・056） */
    async add(by: Editor, mapId: string, body: { revision?: unknown; waypoint?: unknown }): Promise<WaypointEditResult> {
      const now = await current(mapId, body.revision);
      if ('refused' in now) return { kind: 'refused', ...now.refused };
      const checked = checkWaypoint((body.waypoint ?? {}) as Record<string, unknown>, grids.grid(mapId)!, now.book.waypoints, null);
      if (!checked.ok) return { ...checked, kind: 'refused' };
      return commit(mapId, now, { action: 'ADD', name: checked.waypoint.name, before: null, after: checked.waypoint, by });
    },

    /** 直す（位置・向き・名前・別名・充電の印。MAP-044・047・060・061） */
    async update(by: Editor, mapId: string, name: string, body: { revision?: unknown; waypoint?: unknown }): Promise<WaypointEditResult> {
      const now = await current(mapId, body.revision);
      if ('refused' in now) return { kind: 'refused', ...now.refused };
      const before = now.book.waypoints.find((w) => sameName(w.name, name));
      if (!before) return { kind: 'refused', refusal: 'WAYPOINT_NOT_FOUND', name };
      const others = now.book.waypoints.filter((w) => w !== before);
      const checked = checkWaypoint((body.waypoint ?? {}) as Record<string, unknown>, grids.grid(mapId)!, others, before);
      if (!checked.ok) return { ...checked, kind: 'refused' };
      const tasks = await usingTasks(mapId, before);
      const used = tasks.flatMap((t) => [t.startLocation, t.targetLocation]).filter((l): l is string => l != null && usesWaypoint(before, l));
      if (blockedByTasks(before, checked.waypoint, used)) return { kind: 'refused', refusal: 'USED_BY_TASKS', tasks: tasks.map(({ id, title }) => ({ id, title })) };
      return commit(mapId, now, { action: 'UPDATE', name: before.name, before, after: checked.waypoint, by });
    },

    /** 消す（確かめは画面がしたあと。MAP-047・058） */
    async remove(by: Editor, mapId: string, name: string, revision: unknown): Promise<WaypointEditResult> {
      const now = await current(mapId, revision);
      if ('refused' in now) return { kind: 'refused', ...now.refused };
      const before = now.book.waypoints.find((w) => sameName(w.name, name));
      if (!before) return { kind: 'refused', refusal: 'WAYPOINT_NOT_FOUND', name };
      const tasks = await usingTasks(mapId, before);
      if (tasks.length > 0) return { kind: 'refused', refusal: 'USED_BY_TASKS', tasks: tasks.map(({ id, title }) => ({ id, title })) };
      return commit(mapId, now, { action: 'DELETE', name: before.name, before, after: null, by });
    },

    /** DB に地点を持っている地図すべてを、全車両に送り直す（車両との通信網につながるたび。MAP-052） */
    publishAll(): void {
      for (const b of saved.values()) publisher.publish(b);
    },
  };
}

export type WaypointEditing = ReturnType<typeof makeWaypointEditing>;
