// fleet-monitoring/logExport.ts
// 車両の記録の書き出し（表計算のファイル）の中身を作る。画面（Logs.tsx）から使う。純粋な関数だけ（テストは logExport.test.ts）
import { LEVEL_JA, type Log, type Role } from '../../shared/store/data';

/** 書き出す件数の上限。合う記録がこれより多ければ、新しい順にここまで（FLEET-092） */
export const EXPORT_MAX = 10_000;

/** 書き出す表（1行目が項目名）。技術の詳細は管理者にだけ見せるので、管理者のときだけ項目に入れる（FLEET-092・127） */
export function exportRows(list: Log[], vehicles: { id: string; name: string }[], role: Role): string[][] {
  const withDetails = role === 'ADMIN';
  const head = ['日時', '重さ', '車両ID', '車両名', '記録', ...(withDetails ? ['技術の詳細'] : [])];
  return [
    head,
    ...list.map((l) => [
      new Date(l.at).toLocaleString('ja-JP'),
      LEVEL_JA[l.level],
      l.vid ?? '',
      vehicles.find((v) => v.id === l.vid)?.name ?? '',
      l.message,
      ...(withDetails ? [l.details ? JSON.stringify(l.details) : ''] : []),
    ]),
  ];
}

/** 表を、表計算で開けるファイルの中身にする（BOM 付き UTF-8。値はすべて " で囲む） */
export function toCsv(rows: string[][]): string {
  const q = (v: string) => `"${v.replace(/"/g, '""')}"`;
  return '﻿' + rows.map((r) => r.map(q).join(',')).join('\r\n');
}

/** ファイル名（例：ve-con_logs_20261203.csv） */
export function exportFileName(d: Date): string {
  return `ve-con_logs_${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}.csv`;
}

/** 書き出したあとに知らせる文。全部は書き出せなかったときは2つ目も知らせる（FLEET-092） */
export function exportNotices(written: number, total: number): { ok: string; warn: string | null } {
  return {
    ok: `${written.toLocaleString()}件の車両の記録を表計算のファイルに保存しました`,
    warn: total > EXPORT_MAX ? `件数が多いため、新しい順に ${EXPORT_MAX.toLocaleString()} 件までを書き出しました` : null,
  };
}
