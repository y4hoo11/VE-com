// map/waypointRules.ts
// 管理者が地点を足す・直すときの決まり（spec/map/waypoint-editing.feature。2026-12-07 に決めた）。何にも依存しない。
//   - 名前・別名は、前後の空白を取って 1〜64 文字（MAP-048・049）
//   - 大文字・小文字を区別せずに、同じ地図のほかの地点の名前・別名と重なっても、同じ地点の名前と別名どうしで重なっても断る（MAP-048・061）
//   - 位置は、地図の中で、地図で分かっている、壁や障害物から 0.15 m 以上離れた場所（MAP-050）
//   - 向きは -180〜180 度。決めなければ 0 度（MAP-056）
//   - 未完了のタスクが使っている地点は、消す・動かす・名前を変える・タスクが使っている別名を外すことを断る。別名を足すのはよい（MAP-047・060）
import { CELL_UNKNOWN, cellAt, distanceToWallEdge, type OccupancyGrid } from './occupancyGrid.js';
import type { Waypoint } from './waypoints.js';

export const WAYPOINT_NAME_MAX = 64;
/** 地点は、地図の壁や障害物からこの距離より近くに置けない [m]（車両側の確かめの道具 check_waypoints の目安） */
export const WAYPOINT_WALL_CLEARANCE_M = 0.15;
export const WAYPOINT_THETA_MIN_DEG = -180;
export const WAYPOINT_THETA_MAX_DEG = 180;

export type WaypointRefusal =
  | { refusal: 'NAME_REQUIRED' }
  | { refusal: 'NAME_TOO_LONG' }
  | { refusal: 'DUPLICATE_OTHER'; word: string; owner: string }
  | { refusal: 'DUPLICATE_SELF'; word: string }
  | { refusal: 'INVALID_POSITION' }
  | { refusal: 'OUTSIDE_MAP' }
  | { refusal: 'UNKNOWN_AREA' }
  | { refusal: 'TOO_CLOSE_TO_WALL' }
  | { refusal: 'INVALID_THETA' };

export type WaypointCheck = { ok: true; waypoint: Waypoint } | ({ ok: false } & WaypointRefusal);

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const key = (s: string) => s.toLowerCase();
/** 地点の名前と別名（引ける言葉すべて） */
export const waypointWords = (w: Pick<Waypoint, 'name' | 'aliases'>): string[] => [w.name, ...w.aliases];

/**
 * 送られてきた地点を確かめて、地点にする。
 * others は、同じ地図のほかの地点（直すときは、直す地点自身を除く）。before は、直す前の地点（足すときは null）
 */
export function checkWaypoint(input: Record<string, unknown>, grid: OccupancyGrid, others: readonly Waypoint[], before: Waypoint | null): WaypointCheck {
  const name = typeof input.name === 'string' ? input.name.trim() : '';
  if (!name) return { ok: false, refusal: 'NAME_REQUIRED' };
  // 空の別名は無いものとする（画面の空の欄）
  const aliases = (Array.isArray(input.aliases) ? input.aliases : []).map((a) => String(a).trim()).filter((a) => a !== '');
  const words = [name, ...aliases];
  if (words.some((w) => [...w].length > WAYPOINT_NAME_MAX)) return { ok: false, refusal: 'NAME_TOO_LONG' };

  // 同じ地点の中で重なる：新しく入れた言葉のほうを示す（どちらも新しければ後ろのほう）
  const old = new Set(before ? waypointWords(before) : []);
  for (let j = 1; j < words.length; j++) {
    const i = words.findIndex((w) => key(w) === key(words[j]));
    if (i < j) return { ok: false, refusal: 'DUPLICATE_SELF', word: old.has(words[j]) && !old.has(words[i]) ? words[i] : words[j] };
  }
  for (const w of words) {
    const owner = others.find((o) => waypointWords(o).some((ow) => key(ow) === key(w)));
    if (owner) return { ok: false, refusal: 'DUPLICATE_OTHER', word: w, owner: owner.name };
  }

  const { x, y } = input;
  if (!isNum(x) || !isNum(y)) return { ok: false, refusal: 'INVALID_POSITION' };
  const cell = cellAt(grid, x, y);
  if (cell === null) return { ok: false, refusal: 'OUTSIDE_MAP' };
  if (cell === CELL_UNKNOWN) return { ok: false, refusal: 'UNKNOWN_AREA' };
  // 壁のマスの端まで測る（地図のマスは 0.05〜0.15 m と粗いことがあるため）。0.15 m ちょうどを丸めの誤差で落とさないよう、わずかに引く
  if (distanceToWallEdge(grid, x, y, WAYPOINT_WALL_CLEARANCE_M) < WAYPOINT_WALL_CLEARANCE_M - 1e-9) return { ok: false, refusal: 'TOO_CLOSE_TO_WALL' };

  const theta = input.thetaDeg ?? 0;
  if (!isNum(theta) || theta < WAYPOINT_THETA_MIN_DEG || theta > WAYPOINT_THETA_MAX_DEG) return { ok: false, refusal: 'INVALID_THETA' };
  return { ok: true, waypoint: { name, x, y, thetaDeg: theta, aliases, charger: input.charger === true } };
}

/** タスクの出発地・目的地の言葉が、その地点の名前か別名か（大文字・小文字は区別しない） */
export const usesWaypoint = (w: Pick<Waypoint, 'name' | 'aliases'>, location: string | null | undefined): boolean =>
  location != null && waypointWords(w).some((word) => key(word) === key(location.trim()));

/**
 * 未完了のタスクが使っている地点への直しのうち、断るものか（MAP-047・060）。
 * after が null なら消す。usedLocations は、その地点を使っている未完了のタスクの出発地・目的地の言葉
 */
export function blockedByTasks(before: Waypoint, after: Waypoint | null, usedLocations: readonly string[]): boolean {
  if (usedLocations.length === 0) return false;
  if (!after) return true;
  if (after.x !== before.x || after.y !== before.y || after.thetaDeg !== before.thetaDeg) return true;
  if (after.name !== before.name) return true;
  // 外した・変えた別名を、タスクが使っているか
  const kept = new Set(after.aliases.map(key));
  return before.aliases.some((a) => !kept.has(key(a)) && usedLocations.some((l) => key(l.trim()) === key(a)));
}

/**
 * 地点のファイルから写すときに、名前と大文字・小文字だけ違う別名と、重なる別名を外す（MAP-061。2026-12-07 に決めた）
 */
export function cleanImportedWaypoints(list: readonly Waypoint[]): Waypoint[] {
  const named = new Set<string>();
  const kept = list.filter((w) => !named.has(key(w.name)) && named.add(key(w.name)));
  const seen = new Set(named);
  return kept.map((w) => ({ ...w, aliases: w.aliases.filter((a) => !seen.has(key(a)) && seen.add(key(a))) }));
}
