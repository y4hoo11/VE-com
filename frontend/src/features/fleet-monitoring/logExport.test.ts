import { describe, expect, test } from 'vitest';
import type { Log } from '../../shared/store/data';
import { EXPORT_MAX, exportFileName, exportNotices, exportRows, toCsv } from './logExport';

const vehicles = [{ id: 'AGV-01', name: '1号機' }];
const log = (over: Partial<Log> = {}): Log => ({ id: 1, at: new Date('2026-12-03T09:00:00+09:00').getTime(), vid: 'AGV-01', level: 'WARN', message: '定期報告が5秒以上届かないため、通信断にしました', details: { vehicleMessage: 'x' }, ...over });

describe('FLEET-092: 端末の側で、合う車両の記録が 1万件より多ければ、新しい順に 1万件までを書き出し、全部は書き出せなかったと知らせる', () => {
  test('書き出すのは 1万件まで', () => {
    expect(EXPORT_MAX).toBe(10_000);
  });

  test.each([['OPERATOR'], ['VIEWER']] as const)('%s のファイルの項目は「日時」「重さ」「車両ID」「車両名」「記録」で、技術の詳細は入れない', (role) => {
    const rows = exportRows([log()], vehicles, role);
    expect(rows[0]).toEqual(['日時', '重さ', '車両ID', '車両名', '記録']);
    expect(rows[1].slice(1)).toEqual(['警告', 'AGV-01', '1号機', '定期報告が5秒以上届かないため、通信断にしました']);
  });

  test('ファイル名は ve-con_logs_日付', () => {
    expect(exportFileName(new Date(2026, 11, 3))).toBe('ve-con_logs_20261203.csv');
  });

  test('12,000 件に合ったら、10,000 件を保存したことと、全部は書き出せなかったことを知らせる', () => {
    expect(exportNotices(10_000, 12_000)).toEqual({
      ok: '10,000件の車両の記録を表計算のファイルに保存しました',
      warn: '件数が多いため、新しい順に 10,000 件までを書き出しました',
    });
    expect(exportNotices(3, 3).warn).toBeNull();
  });

  test('表計算で開ける形（BOM 付き、" を二重にする）', () => {
    expect(toCsv([['a"b', 'c']])).toBe('﻿"a""b","c"');
  });
});

describe('FLEET-127: 管理者が車両の記録を書き出すと、項目に「技術の詳細」も入る', () => {
  test('管理者のファイルには、技術の詳細の項目が入る', () => {
    const rows = exportRows([log(), log({ id: 2, details: undefined })], vehicles, 'ADMIN');
    expect(rows[0]).toEqual(['日時', '重さ', '車両ID', '車両名', '記録', '技術の詳細']);
    expect(rows[1][5]).toBe('{"vehicleMessage":"x"}');
    expect(rows[2][5]).toBe('');
  });
});
