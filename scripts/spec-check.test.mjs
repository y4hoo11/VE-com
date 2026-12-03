// scripts/spec-check.mjs のテスト（npm run test:scripts）
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, test } from 'vitest';
import { check } from './spec-check.mjs';

let dir;
afterEach(() => dir && rmSync(dir, { recursive: true, force: true }));

// 小さなリポジトリを一時フォルダに作り、check() の結果を返す
function run(files) {
  dir = mkdtempSync(join(tmpdir(), 'spec-check-'));
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  return check(dir);
}
const repo = (files) => run(files).errors;

const HEADER = '  目的: 例\n  範囲外: 例\n';
const feature = (body, table = 'なし') => `@DISPATCH\nFeature: 自動割り当て\n${HEADER}  状態遷移表: ${table}\n\n${body}\n`;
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

  test('タグと Scenario の間の # 問い: は、そのシナリオのもので、前のシナリオのものではない', () => {
    const next = `  @DISPATCH-002 @未確認
    # 問い: これでよいか
  Scenario: 例2
    Given 前提
    When 操作
    Then 結果
`;
    const errors = repo({ 'spec/dispatch/a.feature': feature(scenario('@DISPATCH-001 @ready') + next) });
    expect(errors).toEqual([]);
    const errors2 = repo({ 'spec/dispatch/a.feature': feature(scenario('@DISPATCH-001 @未確認') + next.replace('@未確認', '@ready')) });
    expect(errors2.some((e) => e.includes('# 問い:'))).toBe(true);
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

describe('状態遷移表とシナリオ（シナリオから表の向き。警告）', () => {
  const TABLE = '| タスク | 割り当て |\n|---|---|\n| 割り当て待ち | →割り当て済み [DISPATCH-010] |\n';

  test('表を指す Feature のシナリオが表に無いと警告。落とさない', () => {
    const { errors, warnings } = run({
      'spec/dispatch/a.feature': feature(scenario('@DISPATCH-010 @ready') + scenario('@DISPATCH-011 @ready'), 'spec/dispatch/states/task.md'),
      'spec/dispatch/states/task.md': TABLE,
    });
    expect(errors).toEqual([]);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('DISPATCH-011');
  });

  test('状態遷移表が「なし」の Feature は調べない', () => {
    const { errors, warnings } = run({ 'spec/dispatch/a.feature': feature(scenario('@DISPATCH-011 @ready')) });
    expect(errors).toEqual([]);
    expect(warnings).toEqual([]);
  });
});

describe('？？？ が残る表（警告）', () => {
  const TABLE = '| タスク | 割り当て | 通信断 |\n|---|---|---|\n| 割り当て待ち | →割り当て済み [DISPATCH-010] | ？？？ |\n';

  test('？？？ が残る表を指す Feature に @ready・@done があると警告。落とさない', () => {
    const { errors, warnings } = run({
      'spec/dispatch/a.feature': feature(scenario('@DISPATCH-010 @ready'), 'spec/dispatch/states/task.md'),
      'spec/dispatch/states/task.md': TABLE,
    });
    expect(errors).toEqual([]);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('割り当て待ち×通信断');
    expect(warnings[0]).toContain('spec/dispatch/a.feature');
  });

  test('@未確認 だけなら警告しない', () => {
    const { warnings } = run({
      'spec/dispatch/a.feature': feature(scenario('@DISPATCH-010 @未確認'), 'spec/dispatch/states/task.md'),
      'spec/dispatch/states/task.md': TABLE,
    });
    expect(warnings).toEqual([]);
  });
});

describe('Given・When・Then', () => {
  const steps = (lines) => `  @DISPATCH-001 @ready\n  Scenario: 例\n${lines.map((l) => `    ${l}\n`).join('')}`;

  test('Then が無いと問題', () => {
    const errors = repo({ 'spec/dispatch/a.feature': feature(steps(['Given 前提', 'When 操作'])) });
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain('Then');
  });

  test('And・But は直前のキーワードとみなす（Given の後の And・But は Given）', () => {
    const errors = repo({ 'spec/dispatch/a.feature': feature(steps(['Given 前提', 'And 前提2', 'But 前提3', 'Then 結果'])) });
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain('When');
  });

  test('Given が無いのも問題（タグに関係なく、Given・When・Then は全部要る）', () => {
    const errors = repo({ 'spec/dispatch/a.feature': feature(steps(['When 操作', 'Then 結果']).replace('@ready', '@未確認')) });
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain('Given');
  });

  test('Background の Given も数える（Rule の Background も）', () => {
    const body = '  Rule: 決まり\n    Background:\n      Given 前提\n\n  ' + steps(['When 操作', 'Then 結果']).replace(/\n {2}/g, '\n    ');
    const { errors, warnings } = run({ 'spec/dispatch/a.feature': feature(body) });
    expect(errors).toEqual([]);
    expect(warnings).toEqual([]);
  });

  test('Scenario Outline も調べる', () => {
    const outline = '  @DISPATCH-001 @ready\n  Scenario Outline: 例 <x>\n    Given 前提 <x>\n    Then 結果\n\n    Examples:\n      | x |\n      | 1 |\n';
    const errors = repo({ 'spec/dispatch/a.feature': feature(outline) });
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain('When');
  });
});

describe('Feature の見出しの下の行', () => {
  test('目的・範囲外・状態遷移表の行が無いと問題', () => {
    const errors = repo({ 'spec/dispatch/a.feature': `@DISPATCH\nFeature: 自動割り当て\n  目的: 例\n\n${scenario('@DISPATCH-001 @ready')}` });
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain('「範囲外:」「状態遷移表:」');
  });

  test('状態遷移表は「なし」でよい（理由を添えてもよい）', () => {
    const errors = repo({ 'spec/dispatch/a.feature': feature(scenario('@DISPATCH-001 @ready'), 'なし（状態を持たない）') });
    expect(errors).toEqual([]);
  });

  test('状態遷移表がパスでも「なし」でもないと問題', () => {
    const errors = repo({ 'spec/dispatch/a.feature': feature(scenario('@DISPATCH-001 @ready'), 'あとで書く') });
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain('「なし」');
  });

  test('状態遷移表のパスの表が無いと問題', () => {
    const errors = repo({ 'spec/dispatch/a.feature': feature(scenario('@DISPATCH-001 @ready'), 'spec/dispatch/states/none.md') });
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain('spec/dispatch/states/none.md');
  });
});

// ---------------------------------------------------------------
// レビュー（PR #67）の指摘で足したテスト
// ---------------------------------------------------------------
describe('Feature の見出しの下の行（書き方の揺れと誤り）', () => {
  test('「状態遷移表:」の行が2つあると問題（2行目を黙って捨てない）', () => {
    const body = `@DISPATCH\nFeature: 例\n${HEADER}  状態遷移表: spec/dispatch/states/task.md\n  状態遷移表: spec/dispatch/states/other.md\n\n${scenario('@DISPATCH-010 @ready')}`;
    const errors = repo({ 'spec/dispatch/a.feature': body, 'spec/dispatch/states/task.md': '| タスク | 割り当て |\n|---|---|\n| 待ち | [DISPATCH-010] |\n' });
    expect(errors.some((e) => e.includes('2つあります'))).toBe(true);
  });

  test('「なし」の後ろに .md があっても、表として読まない', () => {
    const { errors, warnings } = run({ 'spec/dispatch/a.feature': feature(scenario('@DISPATCH-001 @ready'), 'なし（状態は spec/dispatch/states/task.md が持つ。書き方は spec/README.md の 5章）') });
    expect(errors).toEqual([]);
    expect(warnings).toEqual([]);
  });

  test('states の下でない .md は状態遷移表のパスにできない', () => {
    const errors = repo({ 'spec/dispatch/a.feature': feature(scenario('@DISPATCH-001 @ready'), 'spec/README.md'), 'spec/README.md': '# README\n' });
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain('状態遷移表のパスではありません');
  });

  test('表のパスは1行に並べていくつでも書ける（読点・空白で区切る）', () => {
    const T = (id) => `## 表\n\n| タスク | 出来事 |\n|---|---|\n| 待ち | [${id}] |\n`;
    const { errors, warnings } = run({
      'spec/dispatch/a.feature': feature(scenario('@DISPATCH-010 @ready') + scenario('@DISPATCH-011 @ready'), 'spec/dispatch/states/task.md、spec/dispatch/states/vehicle.md'),
      'spec/dispatch/states/task.md': T('DISPATCH-010'),
      'spec/dispatch/states/vehicle.md': T('DISPATCH-011'),
    });
    expect(errors).toEqual([]);
    expect(warnings).toEqual([]);
  });

  test('コロンの前の空白と全角のコロンを許す。中身が空なら問題', () => {
    const ok = `@DISPATCH\nFeature: 例\n  目的 : 例\n  範囲外：例\n  状態遷移表: なし\n\n${scenario('@DISPATCH-001 @ready')}`;
    expect(repo({ 'spec/dispatch/a.feature': ok })).toEqual([]);
    const empty = `@DISPATCH\nFeature: 例\n  目的:\n  範囲外: 例\n  状態遷移表: なし\n\n${scenario('@DISPATCH-001 @ready')}`;
    const errors = repo({ 'spec/dispatch/a.feature': empty });
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain('「目的:」の中身が空');
  });

  test('Feature の無い .feature は問題', () => {
    const errors = repo({ 'spec/dispatch/a.feature': '# コメントだけ\n' });
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain('Feature がありません');
  });
});

describe('Given・When・Then（Background と *）', () => {
  test('Feature の直下の Background の Given も数える', () => {
    const body = '  Background:\n    Given 前提\n\n  @DISPATCH-001 @ready\n  Scenario: 例\n    When 操作\n    Then 結果\n';
    const { errors, warnings } = run({ 'spec/dispatch/a.feature': feature(body) });
    expect(errors).toEqual([]);
    expect(warnings).toEqual([]);
  });

  test('Rule の Background は、別の Rule のシナリオには付かない', () => {
    const body = '  Rule: 1つめ\n    Background:\n      Given 前提\n\n    @DISPATCH-001 @ready\n    Scenario: 例1\n      When 操作\n      Then 結果\n\n  Rule: 2つめ\n\n    @DISPATCH-002 @ready\n    Scenario: 例2\n      When 操作\n      Then 結果\n';
    const errors = repo({ 'spec/dispatch/a.feature': feature(body) });
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain('例2');
  });

  test('* は直前と同じ種類。最初の手順が * だと種類が決まらない', () => {
    const ok = '  @DISPATCH-001 @ready\n  Scenario: 例\n    Given 前提\n    When 操作\n    * 操作2\n    Then 結果\n';
    expect(repo({ 'spec/dispatch/a.feature': feature(ok) })).toEqual([]);
    const ng = '  @DISPATCH-002 @ready\n  Scenario: 例\n    * 何か\n    Then 結果\n';
    const errors = repo({ 'spec/dispatch/a.feature': feature(ng) });
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain('When');
  });
});

describe('状態遷移表の読み取り', () => {
  const FEATURE = (ids) => feature(ids.map((id) => scenario(`@${id} @ready`)).join(''), 'spec/dispatch/states/task.md');

  test('/ で分かれたマスの2つ目の [ID] も、表に出てくるとみなす', () => {
    const { warnings } = run({
      'spec/dispatch/a.feature': FEATURE(['DISPATCH-010', 'DISPATCH-011']),
      'spec/dispatch/states/task.md': '## 表\n\n| タスク | 割り当て |\n|---|---|\n| 待ち | →済み [DISPATCH-010] / 拒否 [DISPATCH-011] |\n',
    });
    expect(warnings).toEqual([]);
  });

  test('「表に書けないこと」に書いた [ID] は、表に書けないと認めたものとして警告しない', () => {
    const { warnings } = run({
      'spec/dispatch/a.feature': FEATURE(['DISPATCH-010', 'DISPATCH-011']),
      'spec/dispatch/states/task.md': '## 表\n\n| タスク | 割り当て |\n|---|---|\n| 待ち | [DISPATCH-010] |\n\n## 表に書けないこと\n\n- 同時に起きる割り当て [DISPATCH-011]\n',
    });
    expect(warnings).toEqual([]);
  });

  test('別の表にあるシナリオは、その表を教える', () => {
    const { warnings } = run({
      'spec/dispatch/a.feature': FEATURE(['DISPATCH-010', 'DISPATCH-011']),
      'spec/dispatch/states/task.md': '## 表\n\n| タスク | 割り当て |\n|---|---|\n| 待ち | [DISPATCH-010] |\n',
      'spec/fleet/states/vehicle.md': '## 表\n\n| 車両 | 割り当て |\n|---|---|\n| 待機中 | [DISPATCH-011] |\n',
    });
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('spec/fleet/states/vehicle.md にありますが');
  });

  test('「## 出来事」の表の ？？？ は数えない。「## 表」の ？？？ は半角でも数える', () => {
    const text = '## 出来事\n\n| 出来事 | 中身 |\n|---|---|\n| 通信断 | ？？？ |\n\n## 表\n\n| タスク | 割り当て | 通信断 |\n|---|---|---|\n| 待ち | [DISPATCH-010] | ??? |\n';
    const { warnings } = run({ 'spec/dispatch/a.feature': FEATURE(['DISPATCH-010']), 'spec/dispatch/states/task.md': text });
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('待ち×通信断');
    expect(warnings[0]).not.toContain('中身');
  });

  test('マスの中の \\| は区切りにしない（？？？ の出来事の名前がずれない）', () => {
    const text = '## 表\n\n| タスク | 割り当て \\| 手動 | 通信断 |\n|---|---|---|\n| 待ち | [DISPATCH-010] | ？？？ |\n';
    const { warnings } = run({ 'spec/dispatch/a.feature': FEATURE(['DISPATCH-010']), 'spec/dispatch/states/task.md': text });
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('待ち×通信断');
  });

  test('図などの表の外の ？？？ は数えない', () => {
    const text = '## 表\n\n| タスク | 割り当て |\n|---|---|\n| 待ち | [DISPATCH-010] |\n\n## 図\n\n```mermaid\nnote right of X\n  まだ決まっていない（？？？）\nend note\n```\n';
    const { warnings } = run({ 'spec/dispatch/a.feature': FEATURE(['DISPATCH-010']), 'spec/dispatch/states/task.md': text });
    expect(warnings).toEqual([]);
  });

  test('？？？ の警告は、同じ表を指す Feature がいくつあっても表ごとに1件', () => {
    const table = '## 表\n\n| タスク | 割り当て | 通信断 |\n|---|---|---|\n| 待ち | [DISPATCH-010] [DISPATCH-011] | ？？？ |\n';
    const { warnings } = run({
      'spec/dispatch/a.feature': FEATURE(['DISPATCH-010']),
      'spec/dispatch/b.feature': FEATURE(['DISPATCH-011']),
      'spec/dispatch/states/task.md': table,
    });
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('spec/dispatch/a.feature');
    expect(warnings[0]).toContain('spec/dispatch/b.feature');
  });

  test('？？？ の表を指していない Feature には警告しない', () => {
    const { warnings } = run({
      'spec/dispatch/a.feature': feature(scenario('@DISPATCH-001 @ready')),
      'spec/dispatch/states/task.md': '## 表\n\n| タスク | 割り当て |\n|---|---|\n| 待ち | ？？？ |\n',
    });
    expect(warnings).toEqual([]);
  });
});
