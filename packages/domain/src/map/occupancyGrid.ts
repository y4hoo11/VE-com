// map/occupancyGrid.ts
// 地図の画像（PGM）と地図の設定（maps/<地図名>.yaml）から、マスごとの「壁・通れる・分からない」を作る。
// 判定は Nav2 の trinary と同じ（frontend の shared/store/map.ts と同じ決め方）。何にも依存しない（ファイルは読まない。中身を受け取る）

export const CELL_FREE = 0;
export const CELL_OCCUPIED = 1;
export const CELL_UNKNOWN = 2;

/** 地図の設定（yaml を読んだもの。足りない項目は Nav2 の既定値） */
export interface MapConfig {
  resolution?: number;
  origin?: number[];
  negate?: number;
  occupied_thresh?: number;
  free_thresh?: number;
}

export interface OccupancyGrid {
  /** 1マスの大きさ [m] */
  resolution: number;
  /** 地図の左下の座標 [m] */
  originX: number;
  originY: number;
  cols: number;
  rows: number;
  /** 行 0 が画像の上（地図の北） */
  cells: Uint8Array;
}

const isSpace = (b: number) => b === 0x20 || b === 0x09 || b === 0x0a || b === 0x0d;

/** PGM（P5 = バイナリ）を読む。ヘッダーは「P5 幅 高さ 最大値」で、# から行末はコメント */
export function readPgm(bytes: Uint8Array): { width: number; height: number; maxVal: number; pixels: Uint8Array } {
  let pos = 0;
  const token = () => {
    for (;;) {
      while (pos < bytes.length && isSpace(bytes[pos])) pos++;
      if (bytes[pos] !== 0x23) break; // '#'
      while (pos < bytes.length && bytes[pos] !== 0x0a) pos++;
    }
    let s = '';
    while (pos < bytes.length && !isSpace(bytes[pos])) s += String.fromCharCode(bytes[pos++]);
    return s;
  };
  const magic = token();
  const width = Number(token());
  const height = Number(token());
  const maxVal = Number(token());
  pos++; // ヘッダーの後の空白1つ
  if (magic !== 'P5' || !width || !height || !maxVal || maxVal > 255) throw new Error(`この地図画像は読めません（${magic} ${width}x${height} max=${maxVal}）`);
  return { width, height, maxVal, pixels: bytes.subarray(pos, pos + width * height) };
}

export function buildOccupancyGrid(config: MapConfig, pgmBytes: Uint8Array): OccupancyGrid {
  const pgm = readPgm(pgmBytes);
  const occThresh = config.occupied_thresh ?? 0.65;
  const freeThresh = config.free_thresh ?? 0.25;
  const cells = new Uint8Array(pgm.width * pgm.height);
  pgm.pixels.forEach((v, i) => {
    const occ = config.negate ? v / pgm.maxVal : (pgm.maxVal - v) / pgm.maxVal;
    cells[i] = occ > occThresh ? CELL_OCCUPIED : occ < freeThresh ? CELL_FREE : CELL_UNKNOWN;
  });
  return {
    resolution: config.resolution ?? 0.05,
    originX: config.origin?.[0] ?? 0,
    originY: config.origin?.[1] ?? 0,
    cols: pgm.width,
    rows: pgm.height,
    cells,
  };
}

/** その位置のマス（地図の外なら null） */
function cellOf(grid: OccupancyGrid, x: number, y: number): { col: number; row: number } | null {
  const col = Math.floor((x - grid.originX) / grid.resolution);
  const row = grid.rows - 1 - Math.floor((y - grid.originY) / grid.resolution);
  if (col < 0 || row < 0 || col >= grid.cols || row >= grid.rows) return null;
  return { col, row };
}

export const isInsideMap = (grid: OccupancyGrid, x: number, y: number): boolean => cellOf(grid, x, y) !== null;

/** その位置のマスの中身（CELL_FREE・CELL_OCCUPIED・CELL_UNKNOWN）。地図の外なら null */
export function cellAt(grid: OccupancyGrid, x: number, y: number): number | null {
  const at = cellOf(grid, x, y);
  return at ? grid.cells[at.row * grid.cols + at.col] : null;
}

/**
 * その位置から一番近い壁のマスまでの距離 [m]（マスの中心どうしで測る。その位置が壁のマスなら 0）。
 * limitM より遠くに探さない（見つからなければ Infinity）。地図の外なら Infinity
 */
export function distanceToWall(grid: OccupancyGrid, x: number, y: number, limitM: number): number {
  const at = cellOf(grid, x, y);
  if (!at) return Infinity;
  const r = Math.ceil(limitM / grid.resolution);
  let best = Infinity;
  for (let dr = -r; dr <= r; dr++) {
    for (let dc = -r; dc <= r; dc++) {
      const row = at.row + dr;
      const col = at.col + dc;
      if (row < 0 || col < 0 || row >= grid.rows || col >= grid.cols) continue;
      if (grid.cells[row * grid.cols + col] !== CELL_OCCUPIED) continue;
      best = Math.min(best, Math.hypot(dr, dc) * grid.resolution);
    }
  }
  return best;
}

/**
 * その位置から、一番近い壁のマスの端までの距離 [m]（その位置が壁のマスの中なら 0）。
 * マスの中心どうしで測る distanceToWall より細かい（マスが粗い地図でも、壁から 0.10 m などを見分けられる）。
 * limitM より遠くに探さない（見つからなければ Infinity）。地図の外なら Infinity
 */
export function distanceToWallEdge(grid: OccupancyGrid, x: number, y: number, limitM: number): number {
  const at = cellOf(grid, x, y);
  if (!at) return Infinity;
  const r = Math.ceil(limitM / grid.resolution) + 1;
  let best = Infinity;
  for (let dr = -r; dr <= r; dr++) {
    for (let dc = -r; dc <= r; dc++) {
      const row = at.row + dr;
      const col = at.col + dc;
      if (row < 0 || col < 0 || row >= grid.rows || col >= grid.cols) continue;
      if (grid.cells[row * grid.cols + col] !== CELL_OCCUPIED) continue;
      const left = grid.originX + col * grid.resolution;
      const bottom = grid.originY + (grid.rows - 1 - row) * grid.resolution;
      const dx = Math.max(left - x, 0, x - (left + grid.resolution));
      const dy = Math.max(bottom - y, 0, y - (bottom + grid.resolution));
      best = Math.min(best, Math.hypot(dx, dy));
    }
  }
  return best;
}
