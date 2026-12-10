// マーカーの位置（地図ごと。spec/map/marker-editing.feature）を運行管理システムから読み書きする。
// 見るのはだれでも、直すのは管理者だけ（運行管理システムが確かめる）。値の決まりも運行管理システムが確かめ、断る文をそのまま出す
import { useCallback, useEffect, useState } from 'react';
import { isAxiosError } from 'axios';
import { api } from '../../shared/api/api';
import { S, toast } from '../../shared/store/store';

export type MarkerMount = 'wall' | 'floor';

export interface MarkerItem {
  id: number;
  mount: MarkerMount;
  x: number;
  y: number;
  /** 壁に貼ったマーカーの黒い四角の中心の、床からの高さ [m]。床なら null。人に見せるのは下辺の高さ（markerBottomHeightM） */
  heightM: number | null;
  /** 壁なら表が向いている向き、床なら上辺が向いている向き [度] */
  yawDeg: number;
}

export interface MarkerBook {
  mapId: string;
  /** 直すたびに 1 増える。直すときに送り、ほかの人が先に直していたら断られる（MAP-074） */
  revision: number;
  markers: MarkerItem[];
}

/** 足している・直している途中のマーカー（地図に置く姿を描く）。まだ決めていない値は無い */
export interface MarkerDraft {
  /** 直しているマーカーの番号（地図では、元の位置を薄く描く）。足しているときは無い */
  editingId?: number;
  mount: MarkerMount;
  x?: number;
  y?: number;
  yawDeg?: number;
}

/** 足すときに初めから入れる番号：この地図でまだ使っていない、いちばん小さい番号（0〜49。空きが無ければ空） */
export function nextMarkerId(markers: MarkerItem[]): number | undefined {
  const used = new Set(markers.map((m) => m.id));
  for (let id = 0; id <= 49; id++) if (!used.has(id)) return id;
  return undefined;
}

/** 運行管理システムが画面に送る知らせ（markers:changed） */
export interface MarkersChanged {
  mapId: string;
  action: 'ADD' | 'UPDATE' | 'DELETE';
  markerId: number;
  revision: number;
  byUserId: string;
  byName: string;
}

/** store.ts が markers:changed を受けたときに出す、画面の中の出来事の名前（地図の画面が読み直す） */
export const MARKERS_CHANGED_EVENT = 'vecom:markers-changed';

const ACTION_TEXT: Record<MarkersChanged['action'], string> = { ADD: '足されました', UPDATE: '直されました', DELETE: '消されました' };

/** 直した人を除く全員に出す知らせの文（MAP-062・064・066）。直した本人なら null */
export function markerNotice(e: MarkersChanged, myUserId: string): string | null {
  if (e.byUserId === myUserId) return null;
  return `${e.mapId} のマーカー ${e.markerId} が${ACTION_TEXT[e.action]}（${e.byName}）`;
}

export const MOUNT_TEXT: Record<MarkerMount, string> = { wall: '壁', floor: '床' };

const path = (mapId: string) => `/maps/${encodeURIComponent(mapId)}/markers`;

/** 運行管理システムが断った文（無ければ fallback） */
export const markerError = (e: unknown, fallback: string) =>
  (isAxiosError(e) && (e.response?.data as { error?: string } | undefined)?.error) || fallback;

export const addMarker = (mapId: string, revision: number, marker: MarkerItem) => api.post<MarkerBook>(path(mapId), { revision, marker }).then((r) => r.data);
export const updateMarker = (mapId: string, revision: number, marker: MarkerItem) =>
  api.put<MarkerBook>(`${path(mapId)}/${marker.id}`, { revision, marker }).then((r) => r.data);
export const removeMarker = (mapId: string, revision: number, id: number) => api.delete<MarkerBook>(`${path(mapId)}/${id}`, { params: { revision } }).then((r) => r.data);

/** 表示している地図のマーカーの位置。だれかが直したら読み直す */
export function useMarkers(mapId: string) {
  const [book, setBook] = useState<MarkerBook | null>(null);
  const [error, setError] = useState('');
  const reload = useCallback(() => {
    api
      .get<MarkerBook>(path(mapId))
      .then((r) => {
        setBook(r.data);
        setError('');
      })
      .catch((e) => setError(markerError(e, 'マーカーの位置を読めませんでした')));
  }, [mapId]);
  useEffect(() => {
    reload();
    const onChanged = (e: Event) => {
      if ((e as CustomEvent<MarkersChanged>).detail.mapId === mapId) reload();
    };
    window.addEventListener(MARKERS_CHANGED_EVENT, onChanged);
    return () => window.removeEventListener(MARKERS_CHANGED_EVENT, onChanged);
  }, [mapId, reload]);
  // 地図を替えた直後は、前の地図の分を見せない
  return { book: book?.mapId === mapId ? book : null, setBook, error, reload };
}

// 直した人を除く全員に知らせる（どの画面を開いていても）
window.addEventListener(MARKERS_CHANGED_EVENT, (e) => {
  const text = markerNotice((e as CustomEvent<MarkersChanged>).detail, S.user.id);
  if (text) toast(text);
});
