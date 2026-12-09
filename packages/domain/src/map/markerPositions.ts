// map/markerPositions.ts
// マーカーの位置（地図ごとの、貼ったマーカーの一覧）の決まり（spec/map/marker-editing.feature。2026-12-09 に決めた）。何にも依存しない。
//   - 番号は 0〜49 の整数で、同じ地図の中で重ならない（地図が違えば同じ番号でよい）
//   - 貼り方は壁か床。壁なら中心の床からの高さ（0〜2 m）と表が向いている向き、床なら上辺が向いている向きを持つ。向きは -180〜180 度で、必ず決める
//   - 位置は地図の中。壁に貼るマーカーは、地図の壁から 0.3 m 以内（壁の近くにないと貼れず、読み取れないため）
import { distanceToWall, isInsideMap, type OccupancyGrid } from './occupancyGrid.js';

export type MarkerMount = 'wall' | 'floor';

export interface MarkerPosition {
  /** マーカーの番号（0〜49） */
  id: number;
  mount: MarkerMount;
  x: number;
  y: number;
  /** 壁に貼ったマーカーの中心の、床からの高さ [m]。床なら null */
  heightM: number | null;
  /** 壁なら表が向いている向き、床なら上辺が向いている向き [度]（-180〜180） */
  yawDeg: number;
}

export const MARKER_ID_MIN = 0;
export const MARKER_ID_MAX = 49;
export const MARKER_HEIGHT_MIN_M = 0;
export const MARKER_HEIGHT_MAX_M = 2;
export const MARKER_YAW_MIN_DEG = -180;
export const MARKER_YAW_MAX_DEG = 180;
/** 壁に貼るマーカーは、地図の壁からこの距離以内 [m] */
export const MARKER_WALL_DISTANCE_M = 0.3;

export type MarkerRefusal = 'INVALID_ID' | 'DUPLICATE_ID' | 'INVALID_MOUNT' | 'INVALID_POSITION' | 'OUTSIDE_MAP' | 'FAR_FROM_WALL' | 'INVALID_HEIGHT' | 'INVALID_YAW';

export type MarkerCheck = { ok: true; marker: MarkerPosition } | { ok: false; refusal: MarkerRefusal; id?: number };

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/**
 * 送られてきたマーカーを確かめて、マーカーの位置にする。
 * otherIds は、同じ地図のほかのマーカーの番号（直すときは、直すマーカー自身を除く）
 */
export function checkMarkerPosition(input: Record<string, unknown>, grid: OccupancyGrid, otherIds: readonly number[]): MarkerCheck {
  const { id, mount, x, y, heightM, yawDeg } = input;
  if (!isNum(id) || !Number.isInteger(id) || id < MARKER_ID_MIN || id > MARKER_ID_MAX) return { ok: false, refusal: 'INVALID_ID' };
  if (otherIds.includes(id)) return { ok: false, refusal: 'DUPLICATE_ID', id };
  if (mount !== 'wall' && mount !== 'floor') return { ok: false, refusal: 'INVALID_MOUNT' };
  if (!isNum(x) || !isNum(y)) return { ok: false, refusal: 'INVALID_POSITION' };
  if (!isInsideMap(grid, x, y)) return { ok: false, refusal: 'OUTSIDE_MAP' };
  // マスの中心どうしで測るので、0.3 m ちょうどを丸めの誤差で落とさないよう、わずかに足す
  if (mount === 'wall' && distanceToWall(grid, x, y, MARKER_WALL_DISTANCE_M) > MARKER_WALL_DISTANCE_M + 1e-9) return { ok: false, refusal: 'FAR_FROM_WALL' };
  if (mount === 'wall' && (!isNum(heightM) || heightM < MARKER_HEIGHT_MIN_M || heightM > MARKER_HEIGHT_MAX_M)) return { ok: false, refusal: 'INVALID_HEIGHT' };
  if (!isNum(yawDeg) || yawDeg < MARKER_YAW_MIN_DEG || yawDeg > MARKER_YAW_MAX_DEG) return { ok: false, refusal: 'INVALID_YAW' };
  return { ok: true, marker: { id, mount, x, y, heightM: mount === 'wall' ? (heightM as number) : null, yawDeg } };
}

/** 番号の順に並べる（画面・車両に送る順） */
export const sortMarkers = (markers: readonly MarkerPosition[]): MarkerPosition[] => [...markers].sort((a, b) => a.id - b.id);
