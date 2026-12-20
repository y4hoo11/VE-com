// map/waypoints.ts
// 地点（地点名 → 地図の座標 [m]）のルール（backend の map/waypointService.ts から移した。今のまま）。何にも依存しない。
// ファイルの読み込み（どのファイルを読むか・読み直し）は backend の map/outbound/yamlWaypointFiles.ts。
// 名前の引き方は ROS の agv_navigation/waypoints.py の WaypointBook.find と同じ（名前か別名。大文字・小文字は区別しない）

export interface Waypoint {
  name: string;
  x: number;
  y: number;
  /** 向き [度]（-180〜180）。決めなければ 0 */
  thetaDeg: number;
  aliases: string[];
  charger: boolean;
}

type RawWaypoint = { name?: unknown; x?: unknown; y?: unknown; theta_deg?: unknown; charger?: unknown; aliases?: unknown } | null;

/**
 * 地点ファイルを読んだ中身（YAML を読んだだけで、形は決まっていない）から地点の一覧を作る。
 * 名前が無いもの・座標が数でないものは飛ばす
 */
export function readWaypoints(data: unknown): Waypoint[] {
  const list = (data ?? {}) as { waypoints?: unknown };
  const items = Array.isArray(list.waypoints) ? (list.waypoints as RawWaypoint[]) : [];
  return items.flatMap((w) => {
    const x = Number(w?.x);
    const y = Number(w?.y);
    if (w == null || w.name == null || !Number.isFinite(x) || !Number.isFinite(y)) return [];
    const theta = Number(w.theta_deg ?? 0);
    return [{ name: String(w.name), x, y, thetaDeg: Number.isFinite(theta) ? theta : 0, charger: Boolean(w.charger), aliases: Array.isArray(w.aliases) ? w.aliases.map(String) : [] }];
  });
}

/** 地点名か別名で探す（前後の空白を取り、大文字・小文字は区別しない）。見つからなければ null。画面の地点（名前と別名だけ要る）にも使う（MAP-090） */
export function findWaypoint<W extends Pick<Waypoint, 'name' | 'aliases'>>(list: readonly W[], name: string | null | undefined): W | null {
  if (name == null) return null;
  const key = name.trim().toLowerCase();
  if (!key) return null;
  return list.find((w) => w.name.toLowerCase() === key || w.aliases.some((a) => a.toLowerCase() === key)) ?? null;
}
