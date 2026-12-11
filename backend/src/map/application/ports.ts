// map/application/ports.ts
// 地図の application が外を呼ぶ口（ポート）。実装は map/outbound/、組み立ては main/map.ts（docs/architecture.md の 11・12章）
import type { MarkerPosition, OccupancyGrid, Waypoint } from '@ve-con/domain';

export type { Logger } from '../../shared/application/logger';

/** 地図ごとの地点の一覧を読む口（ファイル。書き換わっていたら読み直す） */
export interface WaypointSource {
  list(mapId: string): Waypoint[];
}

/** 使う地図を全車両に配る口（MQTT。あとから起動した車両にも届く形で送る） */
export interface ActiveMapPublisher {
  publish(mapId: string): void;
}

/** 今の設定の「使う地図」を読む口（設定と承認のコンテキストが持つ。main/map.ts から関数で渡す） */
export interface ActiveMapSetting {
  activeMapId(): Promise<string>;
}

// ---- マーカーの位置（spec/map/marker-editing.feature） ----

/** 地図ごとのマーカーの位置と、その版の番号 */
export interface MarkerBook {
  mapId: string;
  /** 直すたびに 1 増える。まだ一度も直していない地図は 0 */
  revision: number;
  markers: MarkerPosition[];
}

export type MarkerChangeAction = 'ADD' | 'UPDATE' | 'DELETE';

/** マーカーの位置の変更（1つのマーカー） */
export interface MarkerChangeInput {
  action: MarkerChangeAction;
  markerId: number;
  before: MarkerPosition | null;
  after: MarkerPosition | null;
  by: { userId: string; name: string };
}

/** マーカーの位置を読み書きする口（DB） */
export interface MarkerStore {
  read(mapId: string): Promise<MarkerBook>;
  /** 一度でもマーカーの位置を持った地図すべて（つながったときに全車両へ送り直すため） */
  readAll(): Promise<MarkerBook[]>;
  /**
   * 版が expectedRevision のままなら、変更を書いて版を 1 増やし、変更の記録を残す（ひとつのトランザクション）。
   * 版が変わっていたら何も書かずに 'stale'
   */
  write(mapId: string, expectedRevision: number, change: MarkerChangeInput): Promise<{ kind: 'done'; book: MarkerBook } | { kind: 'stale' }>;
}

/** 地図のマス（地図の画像と設定のファイル）を読む口。その地図が無ければ null */
export interface MapGrids {
  grid(mapId: string): OccupancyGrid | null;
}

/** マーカーの位置の一覧を全車両に送る口（MQTT。あとからつながった車両にも届く形で送る） */
export interface MarkerPublisher {
  publish(book: MarkerBook): void;
}

/** マーカーの位置が変わったことを、画面に知らせる口（Socket.IO） */
export interface MarkerNotifier {
  changed(e: { mapId: string; action: MarkerChangeAction; markerId: number; revision: number; byUserId: string; byName: string }): void;
}
