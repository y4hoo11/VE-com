// マーカーの模様の表の形（MAP-091）。車両が読む模様と同じかは、edge_ai の test_marker_patterns.py が OpenCV と見比べる（MAP-092）
import { describe, expect, test } from 'vitest';
import { MARKER_PATTERNS, markerPatternCells } from './markerPatterns.js';

describe('マーカーの模様', () => {
  test('番号 0〜49 の 50 個があり、どれも 16 マスで、重ならない', () => {
    expect(MARKER_PATTERNS).toHaveLength(50);
    for (const p of MARKER_PATTERNS) expect(p).toMatch(/^[01]{16}$/);
    expect(new Set(MARKER_PATTERNS).size).toBe(50);
  });

  test('6 × 6 マスで、外側の1周は黒、内側は表のとおり', () => {
    const cells = markerPatternCells(0);
    expect(cells).toHaveLength(6);
    for (let i = 0; i < 6; i++) {
      expect([cells[0][i], cells[5][i], cells[i][0], cells[i][5]]).toEqual([false, false, false, false]);
    }
    // 番号 0 の内側の上の行は 1011（白・黒・白・白）
    expect(cells[1].slice(1, 5)).toEqual([true, false, true, true]);
  });

  test('番号 0〜49 の外は断る', () => {
    expect(() => markerPatternCells(50)).toThrow(RangeError);
    expect(() => markerPatternCells(-1)).toThrow(RangeError);
  });
});
