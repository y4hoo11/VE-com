import { describe, expect, test } from 'vitest';
import { labelRows } from './vehicleLabels';

describe('地図で重なった車両の名前の段（labelRows）', () => {
  test('離れている車両は、どれも車両のすぐ上（0 段目）', () => {
    const rows = labelRows([{ id: 'A', x: 0, y: 0 }, { id: 'B', x: 3, y: 0 }], 0.8);
    expect([...rows]).toEqual([['A', 0], ['B', 0]]);
  });

  test('ほぼ同じ位置の車両は、名前を 1 段ずつ上へ積む', () => {
    const rows = labelRows([{ id: 'AGV-02', x: 2.225, y: 0.99 }, { id: 'AGV-03', x: 2.23, y: 0.99 }, { id: 'AGV-04', x: 2.2, y: 1.0 }], 0.8);
    expect([...rows]).toEqual([['AGV-02', 0], ['AGV-03', 1], ['AGV-04', 2]]);
  });

  test('空いている段があれば、そこを使う', () => {
    // B は A と、C は B とだけ重なる。C は A と重ならないので 0 段目でよい
    const rows = labelRows([{ id: 'A', x: 0, y: 0 }, { id: 'B', x: 0.7, y: 0 }, { id: 'C', x: 1.4, y: 0 }], 0.8);
    expect([...rows]).toEqual([['A', 0], ['B', 1], ['C', 0]]);
  });
});
