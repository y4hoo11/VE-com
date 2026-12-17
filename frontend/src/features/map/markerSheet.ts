// マーカーの印刷用のファイル（spec/map/marker-printing.feature の MAP-093・094・097・099・100）。
// 1つのマーカーを B3（364 mm × 515 mm）の1枚に、黒い四角の一辺 250 mm の実寸で描き、PDF にする。
//   - 模様のまわりには、模様の1マス分の白いフチを空ける（何も描かない）。フチの外に、切るための薄い線を引く
//   - フチの外の上辺の側に、上を指す矢印と、上にする辺の貼り方を書く。フチの外の下に、マーカーの位置と、100 mm の目盛りの線を書く
//   - 文字は、端末で画像にして貼る（日本語の字形を PDF に入れなくて済むように）。模様・矢印・線は図形で描くので、刷っても寸法が変わらない
//   - 日付などを入れないので、同じマーカーからは、いつも同じファイルができる（MAP-097）
import { MARKER_CELLS, MARKER_SIDE_M, markerBottomHeightM, markerPatternCells } from '@ve-con/domain';
import type { MarkerItem } from './markers';

/** B3 の紙 [mm] */
export const SHEET_W_MM = 364;
export const SHEET_H_MM = 515;
/** 黒い四角の一辺 [mm] と、1マス（= 白いフチ）の大きさ [mm] */
export const PATTERN_MM = MARKER_SIDE_M * 1000;
export const CELL_MM = PATTERN_MM / MARKER_CELLS;
/** 白いフチを含めた四角の、左上の位置と一辺 [mm]（紙の左上から） */
export const BLOCK_MM = PATTERN_MM + 2 * CELL_MM;
export const BLOCK_X_MM = (SHEET_W_MM - BLOCK_MM) / 2;
export const BLOCK_Y_MM = 95;
/** 目盛りの線の長さ [mm] */
export const SCALE_MM = 100;

/** 図形（位置と大きさは、紙の左上からの mm。gray は 0 = 黒・1 = 白） */
export type SheetOp =
  | { kind: 'rect'; x: number; y: number; w: number; h: number; gray: number }
  | { kind: 'arrow'; points: [number, number][]; gray: number }
  | { kind: 'text'; text: string; x: number; y: number; w: number; h: number; fontMm: number };

/** 文字を画像にしたもの（JPEG） */
export interface TextImage {
  jpeg: Uint8Array;
  widthPx: number;
  heightPx: number;
}
export type RenderText = (text: string, box: { w: number; h: number; fontMm: number }) => TextImage;

type SheetMarker = Pick<MarkerItem, 'id' | 'mount' | 'x' | 'y' | 'heightM' | 'yawDeg'>;

const oneDecimal = (v: number) => (Number.isInteger(Math.round(v * 1e6) / 1e5) ? v.toFixed(1) : String(v));
const twoDecimals = (v: number) => (Math.abs(v * 100 - Math.round(v * 100)) < 1e-6 ? v.toFixed(2) : String(v));
const DIRECTION_WORD: Record<number, string> = { 0: '右', 90: '上', 180: '左', [-180]: '左', [-90]: '下' };

/** 上辺の側に書く、貼り方（MAP-093・099） */
export function topEdgeText(m: SheetMarker): string {
  if (m.mount === 'wall') return 'この辺を上（天井の側）にして貼る';
  const word = DIRECTION_WORD[m.yawDeg];
  return word ? `この辺を、地図の${word}の向き（向き ${m.yawDeg} 度）に向けて貼る` : `この辺を、地図の向き ${m.yawDeg} 度に向けて貼る`;
}

/** 模様の下に書く、マーカーの位置（MAP-093・099） */
export function positionText(mapId: string, m: SheetMarker): string {
  const parts = [mapId, `マーカー ${m.id}`, m.mount === 'wall' ? '壁' : '床', `x ${oneDecimal(m.x)}`, `y ${oneDecimal(m.y)}`];
  if (m.mount === 'wall' && m.heightM != null) parts.push(`下辺の高さ ${twoDecimals(markerBottomHeightM(m.heightM))} m`);
  parts.push(`向き ${m.yawDeg} 度`);
  return parts.join('・');
}

/** 1枚に描くもの */
export function sheetOps(mapId: string, m: SheetMarker): SheetOp[] {
  const ops: SheetOp[] = [];
  const cx = SHEET_W_MM / 2;
  const blockBottom = BLOCK_Y_MM + BLOCK_MM;

  // 上辺の側：上を指す矢印と、貼り方
  ops.push({ kind: 'arrow', gray: 0, points: [[cx, 18], [cx + 16, 44], [cx + 6, 44], [cx + 6, 54], [cx - 6, 54], [cx - 6, 44], [cx - 16, 44]] });
  ops.push({ kind: 'text', text: topEdgeText(m), x: BLOCK_X_MM, y: 60, w: BLOCK_MM, h: 24, fontMm: 11 });

  // 切るための薄い線（白いフチのすぐ外）
  const t = 0.3;
  const g = 0.75;
  ops.push({ kind: 'rect', gray: g, x: BLOCK_X_MM - t, y: BLOCK_Y_MM - t, w: BLOCK_MM + 2 * t, h: t });
  ops.push({ kind: 'rect', gray: g, x: BLOCK_X_MM - t, y: blockBottom, w: BLOCK_MM + 2 * t, h: t });
  ops.push({ kind: 'rect', gray: g, x: BLOCK_X_MM - t, y: BLOCK_Y_MM, w: t, h: BLOCK_MM });
  ops.push({ kind: 'rect', gray: g, x: BLOCK_X_MM + BLOCK_MM, y: BLOCK_Y_MM, w: t, h: BLOCK_MM });

  // 模様：黒い四角を描き、白いマスを白で塗る
  const px = BLOCK_X_MM + CELL_MM;
  const py = BLOCK_Y_MM + CELL_MM;
  ops.push({ kind: 'rect', gray: 0, x: px, y: py, w: PATTERN_MM, h: PATTERN_MM });
  markerPatternCells(m.id).forEach((row, r) =>
    row.forEach((white, c) => {
      if (white) ops.push({ kind: 'rect', gray: 1, x: px + c * CELL_MM, y: py + r * CELL_MM, w: CELL_MM, h: CELL_MM });
    }),
  );

  // 模様の下：マーカーの位置
  ops.push({ kind: 'text', text: positionText(mapId, m), x: BLOCK_X_MM, y: blockBottom + 8, w: BLOCK_MM, h: 16, fontMm: 7.5 });

  // 目盛りの線（100 mm。10 mm ごとの目盛り、0・50・100 は長く）
  const sx = cx - SCALE_MM / 2;
  const sy = blockBottom + 40;
  ops.push({ kind: 'rect', gray: 0, x: sx, y: sy, w: SCALE_MM, h: 0.5 });
  for (let i = 0; i <= 10; i++) {
    const long = i % 5 === 0;
    ops.push({ kind: 'rect', gray: 0, x: sx + i * 10 - 0.25, y: sy - (long ? 6 : 3), w: 0.5, h: long ? 6 : 3 });
  }
  ops.push({ kind: 'text', text: '100 mm（刷ったら定規を当て、縮んでいないか確かめる）', x: sx - 60, y: sy + 4, w: SCALE_MM + 120, h: 12, fontMm: 5.5 });
  return ops;
}

// ---- PDF にする ----

const PT = 72 / 25.4;
const n = (v: number) => (Math.round(v * 1000) / 1000).toString();
const ascii = (s: string) => new TextEncoder().encode(s);

/** マーカーを、番号の順に1枚ずつ描いた PDF にする（MAP-093・094） */
export function buildMarkerSheetPdf(mapId: string, markers: readonly SheetMarker[], renderText: RenderText): Uint8Array<ArrayBuffer> {
  const sorted = [...markers].sort((a, b) => a.id - b.id);
  const W = SHEET_W_MM * PT;
  const H = SHEET_H_MM * PT;
  const objects: Uint8Array[][] = [];
  const add = (...parts: Uint8Array[]) => {
    objects.push(parts);
    return objects.length;
  };
  const stream = (dict: string, body: Uint8Array) => [ascii(`<< ${dict} /Length ${body.length} >>\nstream\n`), body, ascii('\nendstream')];

  const catalog = add(ascii('<< /Type /Catalog /Pages 2 0 R >>'));
  const pagesIndex = add(ascii('')); // あとで埋める
  const pageIds: number[] = [];
  for (const m of sorted) {
    const images: { name: string; id: number }[] = [];
    let content = '';
    for (const op of sheetOps(mapId, m)) {
      if (op.kind === 'rect') {
        content += `${n(op.gray)} g ${n(op.x * PT)} ${n(H - (op.y + op.h) * PT)} ${n(op.w * PT)} ${n(op.h * PT)} re f\n`;
      } else if (op.kind === 'arrow') {
        const [first, ...rest] = op.points.map(([x, y]) => `${n(x * PT)} ${n(H - y * PT)}`);
        content += `${n(op.gray)} g ${first} m ${rest.map((p) => `${p} l`).join(' ')} h f\n`;
      } else {
        const img = renderText(op.text, { w: op.w, h: op.h, fontMm: op.fontMm });
        const name = `Im${images.length}`;
        images.push({ name, id: add(...stream(`/Type /XObject /Subtype /Image /Width ${img.widthPx} /Height ${img.heightPx} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode`, img.jpeg)) });
        content += `q ${n(op.w * PT)} 0 0 ${n(op.h * PT)} ${n(op.x * PT)} ${n(H - (op.y + op.h) * PT)} cm /${name} Do Q\n`;
      }
    }
    const contentId = add(...stream('', ascii(content)));
    const xobjects = images.map((i) => `/${i.name} ${i.id} 0 R`).join(' ');
    pageIds.push(add(ascii(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${n(W)} ${n(H)}] /Resources << /XObject << ${xobjects} >> >> /Contents ${contentId} 0 R >>`)));
  }
  objects[pagesIndex - 1] = [ascii(`<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pageIds.length} >>`)];

  const chunks: Uint8Array[] = [ascii('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n')];
  let offset = chunks[0].length;
  const offsets: number[] = [];
  objects.forEach((parts, i) => {
    offsets.push(offset);
    for (const p of [ascii(`${i + 1} 0 obj\n`), ...parts, ascii('\nendobj\n')]) {
      chunks.push(p);
      offset += p.length;
    }
  });
  const xref = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  chunks.push(ascii(`${xref}trailer\n<< /Size ${objects.length + 1} /Root ${catalog} 0 R >>\nstartxref\n${offset}\n%%EOF\n`));

  const out = new Uint8Array(chunks.reduce((s, c) => s + c.length, 0));
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.length;
  }
  return out;
}
