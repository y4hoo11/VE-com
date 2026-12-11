// マーカーの印刷用のファイル（端末の側。spec/map/marker-printing.feature の MAP-093・094・097・099・100）
// MAP-100（車両と同じ読み方で読めるか）は、ここで作った番号 0〜49 のファイルを、edge_ai の test_marker_sheets.py が読んで確かめる
import { readFileSync, writeFileSync } from 'fs';
import path from 'path';
import { markerCenterHeightM, markerPatternCells } from '@ve-con/domain';
import { describe, expect, test, vi } from 'vitest';
import { BLOCK_MM, BLOCK_X_MM, BLOCK_Y_MM, CELL_MM, PATTERN_MM, SHEET_H_MM, SHEET_W_MM, buildMarkerSheetPdf, positionText, sheetOps, topEdgeText, type RenderText, type SheetOp } from './markerSheet';
import type { MarkerItem } from './markers';

/** 1 画素の白い JPEG（文字の画像の代わり） */
const WHITE_JPEG = Uint8Array.from(
  atob(
    '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAIBAQEBAQIBAQECAgICAgQDAgICAgUEBAMEBgUGBgYFBgYGBwkIBgcJBwYGCAsICQoKCgoKBggLDAsKDAkKCgr/2wBDAQICAgICAgUDAwUKBwYHCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgr/wAARCAABAAEDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwD9/KKKKAP/2Q==',
  ),
  (c) => c.charCodeAt(0),
);
const stubText: RenderText = () => ({ jpeg: WHITE_JPEG, widthPx: 1, heightPx: 1 });

/** Background の warehouse_a のマーカー 0・1（下辺の高さ 0.05 m） */
const MARKER_0: MarkerItem = { id: 0, mount: 'wall', x: -13.5, y: 1.0, heightM: markerCenterHeightM(0.05), yawDeg: 90 };
const MARKER_1: MarkerItem = { id: 1, mount: 'wall', x: -13.5, y: 13.5, heightM: markerCenterHeightM(0.05), yawDeg: 180 };
const MARKER_3: MarkerItem = { id: 3, mount: 'floor', x: -10.0, y: 8.0, heightM: null, yawDeg: 90 };

const rects = (ops: SheetOp[]) => ops.filter((o): o is Extract<SheetOp, { kind: 'rect' }> => o.kind === 'rect');
const texts = (ops: SheetOp[]) => ops.filter((o): o is Extract<SheetOp, { kind: 'text' }> => o.kind === 'text');
const pdfText = (pdf: Uint8Array) => new TextDecoder('latin1').decode(pdf);
const overlaps = (a: { x: number; y: number; w: number; h: number }, b: { x: number; y: number; w: number; h: number }) =>
  a.x < b.x + b.w - 1e-9 && b.x < a.x + a.w - 1e-9 && a.y < b.y + b.h - 1e-9 && b.y < a.y + a.h - 1e-9;

describe('MAP-093 1つ発行したファイルの形', () => {
  const ops = sheetOps('warehouse_a', MARKER_1);
  const pattern = { x: BLOCK_X_MM + CELL_MM, y: BLOCK_Y_MM + CELL_MM, w: PATTERN_MM, h: PATTERN_MM };
  const block = { x: BLOCK_X_MM, y: BLOCK_Y_MM, w: BLOCK_MM, h: BLOCK_MM };

  test('B3（364 mm × 515 mm）の1枚', () => {
    const pdf = pdfText(buildMarkerSheetPdf('warehouse_a', [MARKER_1], stubText));
    expect(pdf).toContain('/Count 1');
    expect(pdf).toContain(`/MediaBox [0 0 ${Math.round(((SHEET_W_MM * 72) / 25.4) * 1000) / 1000} ${Math.round(((SHEET_H_MM * 72) / 25.4) * 1000) / 1000}]`);
  });

  test('番号 1 の模様を、黒い四角の一辺 250 mm の実寸で描き、白いマスは表のとおり', () => {
    expect(rects(ops)).toContainEqual({ kind: 'rect', gray: 0, ...pattern });
    const whites = rects(ops).filter((r) => r.gray === 1);
    const expected = markerPatternCells(1).flatMap((row, r) => row.flatMap((white, c) => (white ? [{ x: pattern.x + c * CELL_MM, y: pattern.y + r * CELL_MM }] : [])));
    expect(whites.map(({ x, y }) => ({ x, y }))).toEqual(expected);
    expect(whites.every((w) => w.w === CELL_MM && w.h === CELL_MM)).toBe(true);
  });

  test('模様のまわりの1マス分の白いフチには、何も描かない', () => {
    const inMargin = ops.filter((o) => o.kind !== 'arrow' && overlaps(o, block) && !(o.x >= pattern.x - 1e-9 && o.y >= pattern.y - 1e-9 && o.x + o.w <= pattern.x + pattern.w + 1e-9 && o.y + o.h <= pattern.y + pattern.h + 1e-9));
    expect(inMargin).toEqual([]);
    expect(CELL_MM).toBeCloseTo(250 / 6);
  });

  test('白いフチの外の、上辺の側に、上を指す矢印と貼り方を書く', () => {
    const arrow = ops.find((o) => o.kind === 'arrow');
    expect(arrow).toBeDefined();
    const ys = arrow!.points.map(([, y]) => y);
    expect(Math.max(...ys)).toBeLessThan(BLOCK_Y_MM);
    // 先（いちばん上の点）が、紙の真ん中にある
    const tip = arrow!.points.reduce((a, b) => (b[1] < a[1] ? b : a));
    expect(tip[0]).toBe(SHEET_W_MM / 2);
    const top = texts(ops).find((t) => t.text === 'この辺を上（天井の側）にして貼る');
    expect(top!.y + top!.h).toBeLessThan(BLOCK_Y_MM);
  });

  test('白いフチの外に、長さ 100 mm の目盛りの線を書く', () => {
    const bar = rects(ops).find((r) => r.gray === 0 && r.w === 100);
    expect(bar).toBeDefined();
    expect(bar!.y).toBeGreaterThan(BLOCK_Y_MM + BLOCK_MM);
  });

  test('模様の下に、マーカーの位置を書く', () => {
    const label = texts(ops).find((t) => t.text === 'warehouse_a・マーカー 1・壁・x -13.5・y 13.5・下辺の高さ 0.05 m・向き 180 度');
    expect(label!.y).toBeGreaterThan(BLOCK_Y_MM + BLOCK_MM);
  });
});

describe('MAP-099 貼る場所に合わせた書き添え', () => {
  test.each([
    { where: '壁', m: MARKER_1, top: 'この辺を上（天井の側）にして貼る', label: 'warehouse_a・マーカー 1・壁・x -13.5・y 13.5・下辺の高さ 0.05 m・向き 180 度' },
    { where: '床', m: MARKER_3, top: 'この辺を、地図の上の向き（向き 90 度）に向けて貼る', label: 'warehouse_a・マーカー 3・床・x -10.0・y 8.0・向き 90 度' },
  ])('$where', ({ m, top, label }) => {
    expect(topEdgeText(m)).toBe(top);
    expect(positionText('warehouse_a', m)).toBe(label);
  });

  test('地図の上下左右でない向きは、角度だけを書く', () => {
    expect(topEdgeText({ ...MARKER_3, yawDeg: 45 })).toBe('この辺を、地図の向き 45 度に向けて貼る');
  });
});

test('MAP-094 まとめて発行したら、番号の順に、1枚に1つずつ描く', () => {
  const render = vi.fn(stubText);
  const pdf = pdfText(buildMarkerSheetPdf('warehouse_a', [MARKER_1, MARKER_0], render));
  expect(pdf).toContain('/Count 2');
  const labels = render.mock.calls.map(([t]) => t).filter((t) => t.startsWith('warehouse_a・'));
  expect(labels).toEqual(['warehouse_a・マーカー 0・壁・x -13.5・y 1.0・下辺の高さ 0.05 m・向き 90 度', 'warehouse_a・マーカー 1・壁・x -13.5・y 13.5・下辺の高さ 0.05 m・向き 180 度']);
});

test('MAP-097 同じマーカーをもう一度発行したら、前と同じファイルになる', () => {
  expect(buildMarkerSheetPdf('warehouse_a', [MARKER_1], stubText)).toEqual(buildMarkerSheetPdf('warehouse_a', [MARKER_1], stubText));
});

test('MAP-100 番号 0〜49 のファイルを、車両の側のテストが読む形で置く（古ければ失敗する）', () => {
  const fixture = path.resolve(__dirname, '../../../../edge_ai/ros2_ws/src/agv_vision/test/fixtures/marker-sheets-0-49.pdf');
  const all = Array.from({ length: 50 }, (_, id): MarkerItem => ({ id, mount: 'wall', x: 0, y: 0, heightM: markerCenterHeightM(0.05), yawDeg: 0 }));
  const pdf = buildMarkerSheetPdf('test', all, stubText);
  if (process.env.UPDATE_FIXTURES) writeFileSync(fixture, pdf);
  // 作り方を変えたら、UPDATE_FIXTURES=1 npm test -w frontend -- markerSheet で置き直す
  expect(Buffer.from(pdf).equals(readFileSync(fixture))).toBe(true);
});
