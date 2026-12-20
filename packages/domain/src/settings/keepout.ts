// settings/keepout.ts
// 設定「立入禁止エリアの追加・削除」の値の形と、足す・消すの見分け（spec/settings/setting-values.feature の冒頭、change-requests.feature の SETTINGS-113・114）。何にも依存しない。
//   値は、地図ごとの四角（地図の軸にそった x・y の範囲。m、地図の座標）の一覧。保存するときは JSON の文字列にする（例: {"warehouse_a":[{"x1":2,"y1":0,"x2":4,"y2":1}]}）。
//   四角が1つも無いときは、既定と同じ「未設定」にする（一度も変えていないときの値と、全部消したあとの値を同じにするため）。
//   前の作りで保存した自由文（JSON として読めない文）は、そのまま残しておき、読めない値として扱う（DB は書き換えない）
import { isMapId } from '../map/mapId.js';

/** 立入禁止エリアの四角1つ [m]。x1 < x2、y1 < y2 */
export interface KeepoutRect {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

/** 地図の名前 → その地図の立入禁止エリアの四角 */
export type KeepoutAreas = Record<string, KeepoutRect[]>;

/** 立入禁止エリアが1つも無いときの値（設定の既定値と同じ） */
export const KEEPOUT_UNSET = '未設定';

/**
 * 値を読む。「未設定」は四角なし。地図ごとの四角の一覧として読めなければ null
 * （前の作りの自由文、形の合わない JSON、名前の形が合わない地図、x1 < x2・y1 < y2 でない四角）
 */
export function parseKeepout(raw: string): KeepoutAreas | null {
  if (raw === KEEPOUT_UNSET) return {};
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof data !== 'object' || data === null || Array.isArray(data)) return null;
  const out: KeepoutAreas = {};
  for (const [mapId, list] of Object.entries(data as Record<string, unknown>)) {
    if (!isMapId(mapId) || !Array.isArray(list)) return null;
    const rects: KeepoutRect[] = [];
    for (const r of list) {
      const rect = readRect(r);
      if (!rect) return null;
      rects.push(rect);
    }
    out[mapId] = rects;
  }
  return out;
}

function readRect(r: unknown): KeepoutRect | null {
  if (typeof r !== 'object' || r === null || Array.isArray(r)) return null;
  const o = r as Record<string, unknown>;
  if (Object.keys(o).length !== 4) return null;
  const [x1, y1, x2, y2] = [o.x1, o.y1, o.x2, o.y2];
  if (![x1, y1, x2, y2].every((n) => typeof n === 'number' && Number.isFinite(n))) return null;
  const rect = { x1, y1, x2, y2 } as KeepoutRect;
  return isKeepoutRect(rect) ? rect : null;
}

/** 四角の形が合っているか（どの数も有限で、x1 < x2・y1 < y2） */
export const isKeepoutRect = (r: KeepoutRect): boolean => [r.x1, r.y1, r.x2, r.y2].every(Number.isFinite) && r.x1 < r.x2 && r.y1 < r.y2;

const sameRect = (a: KeepoutRect, b: KeepoutRect): boolean => a.x1 === b.x1 && a.y1 === b.y1 && a.x2 === b.x2 && a.y2 === b.y2;
const byPosition = (a: KeepoutRect, b: KeepoutRect): number => a.x1 - b.x1 || a.y1 - b.y1 || a.x2 - b.x2 || a.y2 - b.y2;

/**
 * 保存する文字列にする。地図は名前の順、四角は左下の位置の順に並べ、同じ四角は1つにまとめ、四角の無い地図は外す。
 * 同じエリアなら、足した順にかかわらず同じ文字列になる（「現在の値と同じ」を文字列で比べられるように）。四角が1つも無ければ「未設定」
 */
export function formatKeepout(areas: KeepoutAreas): string {
  const out: KeepoutAreas = {};
  for (const mapId of Object.keys(areas).sort()) {
    const rects: KeepoutRect[] = [];
    for (const r of [...areas[mapId]].sort(byPosition)) {
      if (!rects.some((x) => sameRect(x, r))) rects.push({ x1: r.x1, y1: r.y1, x2: r.x2, y2: r.y2 });
    }
    if (rects.length) out[mapId] = rects;
  }
  return Object.keys(out).length ? JSON.stringify(out) : KEEPOUT_UNSET;
}

/**
 * 今の値から希望する値に変えると、消える四角があるか（SETTINGS-113・114）。
 * 今の値が読めない（前の作りの自由文）ときは、それを消して置き換えることになるので、消すものがあるとみなす（危ない側に倒す）
 */
export function keepoutRemoves(current: string, requested: string): boolean {
  const before = parseKeepout(current);
  const after = parseKeepout(requested);
  if (!before) return true;
  if (!after) return false; // 希望する値の形は、値のチェック（validation.ts）が先に断る
  return Object.entries(before).some(([mapId, rects]) => rects.some((r) => !(after[mapId] ?? []).some((x) => sameRect(x, r))));
}
