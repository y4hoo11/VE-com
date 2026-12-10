// map/markerPositions.ts
// マーカーの位置（地図ごとの、貼ったマーカーの一覧）の決まり（spec/map/marker-editing.feature。2026-12-09 に決めた）。何にも依存しない。
//   - 番号は 0〜49 の整数で、同じ地図の中で重ならない（地図が違えば同じ番号でよい）
//   - 貼り方は壁か床。壁なら高さと表が向いている向き、床なら上辺が向いている向きを持つ。向きは -180〜180 度で、必ず決める
//   - 高さは、持つのも車両に送るのも黒い四角の中心の高さ。人が入れて見るのは、黒い四角の下辺の高さ（下辺の高さ。2026-12-10 に決めた）。
//     下辺の高さは 0.05〜1.875 m（白いフチが床より上に収まり、中心は 2 m まで）
//   - 位置は地図の中。壁に貼るマーカーは、地図の壁から 0.3 m 以内（壁の近くにないと貼れず、読み取れないため）
import { distanceToWall, isInsideMap, type OccupancyGrid } from './occupancyGrid.js';

export type MarkerMount = 'wall' | 'floor';

export interface MarkerPosition {
  /** マーカーの番号（0〜49） */
  id: number;
  mount: MarkerMount;
  x: number;
  y: number;
  /** 壁に貼ったマーカーの黒い四角の中心の、床からの高さ [m]。床なら null。人に見せるときは markerBottomHeightM で下辺の高さにする */
  heightM: number | null;
  /** 壁なら表が向いている向き、床なら上辺が向いている向き [度]（-180〜180） */
  yawDeg: number;
}

export const MARKER_ID_MIN = 0;
export const MARKER_ID_MAX = 49;
/** 全マーカーの黒い四角の一辺 [m]（2026-12-04 に決めた。vehicle-control の marker-localization.feature） */
export const MARKER_SIDE_M = 0.25;
/** 模様のまわりの白いフチ [m]。模様の1マス（黒い四角の一辺は 6 マス） */
export const MARKER_MARGIN_M = MARKER_SIDE_M / 6;
/** 下辺の高さの下限 [m]。白いフチ（約 0.042 m）が床より上に収まるよう、切り上げた */
export const MARKER_BOTTOM_MIN_M = 0.05;
/** 下辺の高さの上限 [m]。中心が 2 m まで */
export const MARKER_BOTTOM_MAX_M = 1.875;
/** 足すときの下辺の高さの初めの値 [m]。カメラ（床から 0.15 m・下へ 15 度。marker-localization.feature）にいちばん近い、下限にした */
export const MARKER_BOTTOM_DEFAULT_M = MARKER_BOTTOM_MIN_M;
export const MARKER_YAW_MIN_DEG = -180;
export const MARKER_YAW_MAX_DEG = 180;
/** 壁に貼るマーカーは、地図の壁からこの距離以内 [m] */
export const MARKER_WALL_DISTANCE_M = 0.3;

const roundMicro = (v: number) => Math.round(v * 1e6) / 1e6;
/** 下辺の高さ → 中心の高さ [m] */
export const markerCenterHeightM = (bottomM: number): number => roundMicro(bottomM + MARKER_SIDE_M / 2);
/** 中心の高さ → 下辺の高さ [m] */
export const markerBottomHeightM = (centerM: number): number => roundMicro(centerM - MARKER_SIDE_M / 2);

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
  if (mount === 'wall' && (!isNum(heightM) || markerBottomHeightM(heightM) < MARKER_BOTTOM_MIN_M || markerBottomHeightM(heightM) > MARKER_BOTTOM_MAX_M)) return { ok: false, refusal: 'INVALID_HEIGHT' };
  if (!isNum(yawDeg) || yawDeg < MARKER_YAW_MIN_DEG || yawDeg > MARKER_YAW_MAX_DEG) return { ok: false, refusal: 'INVALID_YAW' };
  return { ok: true, marker: { id, mount, x, y, heightM: mount === 'wall' ? (heightM as number) : null, yawDeg } };
}

/** 番号の順に並べる（画面・車両に送る順） */
export const sortMarkers = (markers: readonly MarkerPosition[]): MarkerPosition[] => [...markers].sort((a, b) => a.id - b.id);
