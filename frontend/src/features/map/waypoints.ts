// 地点（地図ごと。spec/map/waypoint-editing.feature）を運行管理システムから読み書きする。
// 見るのはだれでも、直すのは管理者だけ（運行管理システムが確かめる）。値の決まりも運行管理システムが確かめ、断る文をそのまま出す
import { useCallback, useEffect, useState } from 'react';
import { isAxiosError } from 'axios';
import { api } from '../../shared/api/api';
import type { ServerWaypoint } from '../../shared/store/map';
import { S, toast } from '../../shared/store/store';

export type WaypointItem = ServerWaypoint;

export interface WaypointBook {
  mapId: string;
  /** 直すたびに 1 増える。直すときに送り、ほかの人が先に直していたら断られる（MAP-057） */
  revision: number;
  waypoints: WaypointItem[];
}

/** 足している・直している途中の地点（WaypointPanel が MapPage に知らせ、MapView が置く姿を琥珀色で描く） */
export interface WaypointDraft {
  /** 直している地点の、直す前の名前（地図では、元の位置を薄く描く）。足しているときは無い */
  editingName?: string;
  /** 欄に書いた名前（地図の印に添える） */
  name: string;
  x?: number;
  y?: number;
  thetaDeg?: number;
  charger: boolean;
}

/** 運行管理システムが画面に送る知らせ（waypoints:changed） */
export interface WaypointsChanged {
  mapId: string;
  action: 'ADD' | 'UPDATE' | 'DELETE';
  /** 直す前の名前（足したときは足した名前） */
  name: string;
  /** 直したあとの名前（消したときは null） */
  newName: string | null;
  revision: number;
  byUserId: string;
  byName: string;
}

/** store.ts が waypoints:changed を受けて地点を読み直したあとに出す、画面の中の出来事の名前 */
export const WAYPOINTS_CHANGED_EVENT = 'vecom:waypoints-changed';

const ACTION_TEXT: Record<WaypointsChanged['action'], string> = { ADD: '足されました', UPDATE: '直されました', DELETE: '消されました' };

/** 直した人を除く全員に出す知らせの文（MAP-043・044・058）。直した本人なら null */
export function waypointNotice(e: WaypointsChanged, myUserId: string): string | null {
  if (e.byUserId === myUserId) return null;
  return `${e.mapId} に地点 ${e.name} が${ACTION_TEXT[e.action]}（${e.byName}）`;
}

/** 地点が無い地図で示す文（MAP-041。地点を足せるのは管理者だけなので、見る人の役割で変える） */
export const noWaypointsText = (admin: boolean) => (admin ? 'この地図には地点がありません。地点を足してください' : 'この地図には地点がありません。管理者に地点を足してもらってください');

/** 車両がまだ地点の一覧を受け取れないことの注意（MAP-102。車両が受け取れるようになったら消す） */
export const VEHICLE_NOT_READY_TEXT = '車両はまだ地点の一覧を受け取れません。ここで直した地点は、車両側の地点のファイルにも書いてください';

const path = (mapId: string) => `/maps/${encodeURIComponent(mapId)}/waypoints`;

/** 運行管理システムが断った文と、使っているタスク（無ければ fallback） */
export function waypointError(e: unknown, fallback: string): { error: string; tasks: { id: string; title: string }[] } {
  const data = isAxiosError(e) ? (e.response?.data as { error?: string; tasks?: { id: string; title: string }[] } | undefined) : undefined;
  return { error: data?.error || fallback, tasks: data?.tasks ?? [] };
}

export const addWaypoint = (mapId: string, revision: number, waypoint: Partial<WaypointItem>) => api.post<WaypointBook>(path(mapId), { revision, waypoint }).then((r) => r.data);
export const updateWaypoint = (mapId: string, revision: number, name: string, waypoint: Partial<WaypointItem>) =>
  api.put<WaypointBook>(`${path(mapId)}/${encodeURIComponent(name)}`, { revision, waypoint }).then((r) => r.data);
export const removeWaypoint = (mapId: string, revision: number, name: string) =>
  api.delete<WaypointBook>(`${path(mapId)}/${encodeURIComponent(name)}`, { params: { revision } }).then((r) => r.data);

/** 表示している地図の、運行管理システムの地点。だれかが直したら読み直す */
export function useWaypointBook(mapId: string) {
  const [book, setBook] = useState<WaypointBook | null>(null);
  const [error, setError] = useState('');
  const reload = useCallback(() => {
    api
      .get<WaypointBook>(path(mapId))
      .then((r) => {
        setBook(r.data);
        setError('');
      })
      .catch((e) => setError(waypointError(e, '地点を読めませんでした').error));
  }, [mapId]);
  useEffect(() => {
    reload();
    const onChanged = (e: Event) => {
      if ((e as CustomEvent<WaypointsChanged>).detail.mapId === mapId) reload();
    };
    window.addEventListener(WAYPOINTS_CHANGED_EVENT, onChanged);
    return () => window.removeEventListener(WAYPOINTS_CHANGED_EVENT, onChanged);
  }, [mapId, reload]);
  // 地図を替えた直後は、前の地図の分を見せない
  return { book: book?.mapId === mapId ? book : null, setBook, error, reload };
}

// 直した人を除く全員に知らせる（どの画面を開いていても）
window.addEventListener(WAYPOINTS_CHANGED_EVENT, (e) => {
  const text = waypointNotice((e as CustomEvent<WaypointsChanged>).detail, S.user.id);
  if (text) toast(text);
});
