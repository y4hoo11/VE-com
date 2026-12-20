import { describe, expect, test } from 'vitest';
import { fmtT } from './uiUtils';

describe('時刻の書式（fmtT）', () => {
  const now = new Date(2026, 11, 17, 14, 0, 0).getTime();

  test('今日の時刻は、時・分・秒だけ', () => {
    expect(fmtT(new Date(2026, 11, 17, 9, 5, 3).getTime(), now)).toBe('09:05:03');
  });

  test('前の日の時刻は、日付も付ける', () => {
    expect(fmtT(new Date(2026, 11, 16, 23, 59, 59).getTime(), now)).toBe('12/16 23:59:59');
    expect(fmtT(new Date(2026, 10, 26, 16, 7, 58).getTime(), now)).toBe('11/26 16:07:58');
  });

  test('去年の同じ月日も、今日とは見なさない', () => {
    expect(fmtT(new Date(2025, 11, 17, 9, 0, 0).getTime(), now)).toBe('12/17 09:00:00');
  });
});
