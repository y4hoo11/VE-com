// マーカーの位置の決まり（spec/map/marker-editing.feature の MAP-069・070）の細かい分かれ道。
// シナリオのテスト（backend/test/scenarios/map/marker-editing.test.ts）は本物の warehouse_a で確かめる
import { describe, expect, test } from 'vitest';
import { buildOccupancyGrid, distanceToWall, isInsideMap } from './occupancyGrid.js';
import { checkMarkerPosition, markerBottomHeightM, markerCenterHeightM } from './markerPositions.js';

/** 5x5 マス・1マス 0.1 m・原点 (0, 0)。左の列（x 0〜0.1）だけ壁 */
function smallMap() {
  const header = Uint8Array.from('P5\n# test\n5 5\n255\n', (c) => c.charCodeAt(0));
  const pixels = new Uint8Array(25).fill(254);
  for (let row = 0; row < 5; row++) pixels[row * 5] = 0;
  const bytes = new Uint8Array(header.length + pixels.length);
  bytes.set(header);
  bytes.set(pixels, header.length);
  return buildOccupancyGrid({ resolution: 0.1, origin: [0, 0, 0], negate: 0 }, bytes);
}

/** 下辺の高さ 0.05 m（中心 0.175 m） */
const wall = { id: 1, mount: 'wall', x: 0.25, y: 0.25, heightM: 0.175, yawDeg: 0 };

describe('地図のマス', () => {
  test('地図の中か・壁までの距離', () => {
    const grid = smallMap();
    expect(isInsideMap(grid, 0.45, 0.45)).toBe(true);
    expect(isInsideMap(grid, 0.55, 0.1)).toBe(false);
    expect(isInsideMap(grid, -0.01, 0.1)).toBe(false);
    expect(distanceToWall(grid, 0.05, 0.05, 0.3)).toBe(0);
    expect(distanceToWall(grid, 0.25, 0.05, 0.3)).toBeCloseTo(0.2);
    expect(distanceToWall(grid, 0.45, 0.05, 0.3)).toBe(Infinity);
  });
});

describe('マーカーの位置の決まり', () => {
  test('決まりに合えば、マーカーの位置にする。床なら高さを持たない', () => {
    const grid = smallMap();
    expect(checkMarkerPosition(wall, grid, [0])).toEqual({ ok: true, marker: wall });
    expect(checkMarkerPosition({ ...wall, mount: 'floor', x: 0.45, heightM: 0.5 }, grid, [])).toEqual({ ok: true, marker: { ...wall, mount: 'floor', x: 0.45, heightM: null } });
  });

  test.each([
    [{ id: 50 }, 'INVALID_ID'],
    [{ id: -1 }, 'INVALID_ID'],
    [{ id: 1.5 }, 'INVALID_ID'],
    [{ id: '1' }, 'INVALID_ID'],
    [{ id: 0 }, 'DUPLICATE_ID'],
    [{ mount: 'ceiling' }, 'INVALID_MOUNT'],
    [{ x: 'a' }, 'INVALID_POSITION'],
    [{ x: 0.6 }, 'OUTSIDE_MAP'],
    [{ x: 0.45 }, 'FAR_FROM_WALL'],
    [{ heightM: 0.165 }, 'INVALID_HEIGHT'],
    [{ heightM: 2.01 }, 'INVALID_HEIGHT'],
    [{ heightM: undefined }, 'INVALID_HEIGHT'],
    [{ yawDeg: 181 }, 'INVALID_YAW'],
    [{ yawDeg: -181 }, 'INVALID_YAW'],
    [{ yawDeg: undefined }, 'INVALID_YAW'],
  ])('%o なら %s で断る', (change, refusal) => {
    expect(checkMarkerPosition({ ...wall, ...change }, smallMap(), [0])).toMatchObject({ ok: false, refusal });
  });

  test('境目：下辺の高さ 0.05・1.875 m（中心 0.175・2 m）、向き -180・180 度、壁からちょうど 0.3 m は受け付ける', () => {
    const grid = smallMap();
    for (const c of [{ heightM: markerCenterHeightM(0.05) }, { heightM: markerCenterHeightM(1.875) }, { yawDeg: -180 }, { yawDeg: 180 }, { x: 0.35 }]) {
      expect(checkMarkerPosition({ ...wall, ...c }, grid, []).ok).toBe(true);
    }
  });
});

describe('下辺の高さ', () => {
  test('中心の高さと、黒い四角の一辺の半分（0.125 m）ずれる。丸めの誤差を残さない', () => {
    expect(markerCenterHeightM(0.05)).toBe(0.175);
    expect(markerBottomHeightM(0.175)).toBe(0.05);
    expect(markerBottomHeightM(0.15)).toBe(0.025);
    expect(markerBottomHeightM(markerCenterHeightM(0.2))).toBe(0.2);
  });
});
