// scripts/spec-check.mjs のテスト（npm run test:scripts）
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, test } from 'vitest';
import { check } from './spec-check.mjs';

let dir;
afterEach(() => dir && rmSync(dir, { recursive: true, force: true }));

// 小さなリポジトリを一時フォルダに作る
function repo(files) {
  dir = mkdtempSync(join(tmpdir(), 'spec-check-'));
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  return check(dir).errors;
}

const feature = (body) => `@DISPATCH\nFeature: 自動割り当て\n\n${body}\n`;
const scenario = (tags, extra = '') => `  ${tags}\n  Scenario: 例\n${extra}    Given 前提\n    When 操作\n    Then 結果\n`;

describe('タグ', () => {
  test('正しいシナリオとテストなら問題なし', () => {
    const errors = repo({
      'spec/dispatch/a.feature': feature(scenario('@DISPATCH-001 @done')),
      'backend/src/a.test.ts': "test('DISPATCH-001 一番近い車両', () => {});",
    });
    expect(errors).toEqual([]);
  });

  test('状態のタグが無い・2つあると問題', () => {
    const errors = repo({ 'spec/dispatch/a.feature': feature(scenario('@DISPATCH-001') + scenario('@DISPATCH-002 @ready @done')) });
    expect(errors.filter((e) => e.includes('状態のタグ'))).toHaveLength(2);
  });

  test('ID のタグが無いと問題', () => {
    const errors = repo({ 'spec/dispatch/a.feature': feature(scenario('@ready')) });
    expect(errors.some((e) => e.includes('ID のタグ'))).toBe(true);
  });

  test('ID を使い回すと問題', () => {
    const errors = repo({ 'spec/dispatch/a.feature': feature(scenario('@DISPATCH-001 @ready') + scenario('@DISPATCH-001 @ready')) });
    expect(errors.some((e) => e.includes('使い回さない'))).toBe(true);
  });
});

describe('問い', () => {
  test('# 問い: が残ったまま @ready にはできない', () => {
    const errors = repo({ 'spec/dispatch/a.feature': feature(scenario('@DISPATCH-001 @ready', '    # 問い: これでよいか\n')) });
    expect(errors.some((e) => e.includes('# 問い:'))).toBe(true);
  });

  test('@未確認 なら # 問い: が残っていてよい', () => {
    const errors = repo({ 'spec/dispatch/a.feature': feature(scenario('@DISPATCH-001 @未確認', '    # 問い: これでよいか\n')) });
    expect(errors).toEqual([]);
  });
});

describe('テストとの対応', () => {
  test('@done なのにテストが無いと問題、@ready ならテストが無くてよい', () => {
    const errors = repo({ 'spec/dispatch/a.feature': feature(scenario('@DISPATCH-001 @done') + scenario('@DISPATCH-002 @ready')) });
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain('DISPATCH-001');
  });

  test('@実機 は # 記録:、再現が安定しない @バグ は # Issue: で代えてよい', () => {
    const errors = repo({
      'spec/safety/a.feature': feature(
        scenario('@DISPATCH-001 @done @実機', '    # 記録: 2026-12-01 車体のボタンで止まった\n') +
          scenario('@DISPATCH-002 @バグ', '    # Issue: https://github.com/y4hoo11/VE-con/issues/1\n'),
      ),
    });
    expect(errors).toEqual([]);
  });

  test('Python と C++ のテストも探す', () => {
    const errors = repo({
      'spec/dispatch/a.feature': feature(scenario('@DISPATCH-001 @done') + scenario('@DISPATCH-002 @done')),
      'edge_ai/x/test/test_a.py': 'def test_dispatch_001():  # DISPATCH-001\n    pass\n',
      'esp32_firmware/test_host/test_main.cpp': '// DISPATCH-002\n',
    });
    expect(errors).toEqual([]);
  });

  test('テストが仕様にない ID を使うと問題（仕様で使っている頭の部分だけ調べる）', () => {
    const errors = repo({
      'spec/dispatch/a.feature': feature(scenario('@DISPATCH-001 @ready')),
      'backend/src/a.test.ts': "test('DISPATCH-099', () => {}); test('AGV-001 は車両の名前', () => {});",
    });
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain('DISPATCH-099');
  });
});

describe('状態遷移表', () => {
  test('表の [ID] にシナリオが無いと問題', () => {
    const errors = repo({
      'spec/dispatch/a.feature': feature(scenario('@DISPATCH-010 @ready')),
      'spec/dispatch/states/task.md': '| タスク | 割り当て |\n|---|---|\n| PENDING | →ASSIGNED [DISPATCH-010] / 拒否 [DISPATCH-011] |\n',
    });
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain('DISPATCH-011');
  });
});
