// 地図で車両が重なったときの、名前の段。重なる車両の名前を上へずらして積み、下の車両も見えるようにする
// （車両の印の位置は変えない。位置をずらすと、本当の位置と違って見えるため）

type Pt = { id: string; x: number; y: number };

/**
 * 並び順に、名前を何段目（0 が車両のすぐ上）に出すかを決める。
 * near [m] より近い車両どうしは、違う段にする。
 */
export function labelRows(vehicles: Pt[], near: number): Map<string, number> {
  const rows = new Map<string, number>();
  vehicles.forEach((v, i) => {
    const used = new Set(vehicles.slice(0, i).filter((o) => Math.hypot(o.x - v.x, o.y - v.y) < near).map((o) => rows.get(o.id)));
    let row = 0;
    while (used.has(row)) row++;
    rows.set(v.id, row);
  });
  return rows;
}
