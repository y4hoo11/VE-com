#!/usr/bin/env node
// 仕様とテストの対応を確かめる（docs/architecture.md の 15章の 3。段階1a は ID の確認だけ）。
//   node scripts/spec-check.mjs        … 問題があれば一覧を出して終了コード 1
//
// 確かめること
//   1. どのシナリオにも、状態のタグ（@未確認・@ready・@done・@バグ）がちょうど1つある
//   2. どのシナリオにも、ID のタグ（@DISPATCH-001 の形）がちょうど1つあり、ID は使い回されていない
//   3. `# 問い:` が残ったシナリオが @ready・@done になっていない
//   4. @done・@バグ のシナリオの ID が、どれかのテストの中にある
//      （@実機 は `# 記録:`、再現が安定しない @バグ は `# Issue:` のコメントで代えてよい）
//   5. テストが、仕様にない ID を使っていない（仕様で使っている ID の頭の部分に限って調べる）
//   6. 状態遷移表（spec/**/states/*.md）の [ID] が、シナリオにある
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { AstBuilder, GherkinClassicTokenMatcher, Parser } from '@cucumber/gherkin';
import { IdGenerator } from '@cucumber/messages';

const ROOT = process.cwd();
const STATUS_TAGS = ['@未確認', '@ready', '@done', '@バグ'];
const ID_RE = /^@([A-Z][A-Z0-9]*(?:-[A-Z][A-Z0-9]*)*)-(\d{3,})$/;
const ID_IN_TEXT_RE = /\b([A-Z][A-Z0-9]*(?:-[A-Z][A-Z0-9]*)*)-(\d{3,})\b/g;

// テストを探す場所と、テストのファイルの名前の形
const TEST_DIRS = ['backend/src', 'backend/test', 'frontend/src', 'edge_ai', 'esp32_firmware/test_host'];
const TEST_FILE_RE = /(\.test\.tsx?$)|(^test_.*\.py$)|(^test_.*\.cpp$)/;
const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'build', 'install', 'log', '__pycache__']);

let base = ROOT; // 表示するパスの基準（check() の root）
const rel = (p) => relative(base, p).split(sep).join('/');

function walk(dir, pick, out = []) {
  let names;
  try {
    names = readdirSync(dir);
  } catch {
    return out;
  }
  for (const name of names) {
    if (SKIP_DIRS.has(name)) continue;
    const p = join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) walk(p, pick, out);
    else if (pick(name, p)) out.push(p);
  }
  return out;
}

// ---------------------------------------------------------------
// シナリオを読む
// ---------------------------------------------------------------
function parseFeature(file) {
  const parser = new Parser(new AstBuilder(IdGenerator.uuid()), new GherkinClassicTokenMatcher());
  const doc = parser.parse(readFileSync(file, 'utf8'));
  const scenarios = [];
  const collect = (children) => {
    for (const c of children ?? []) {
      if (c.scenario) scenarios.push(c.scenario);
      if (c.rule) collect(c.rule.children);
    }
  };
  collect(doc.feature?.children);
  // コメントを、そのコメントより前で一番近いシナリオに付ける
  const starts = scenarios.map((s) => s.location.line).sort((a, b) => a - b);
  const comments = new Map(scenarios.map((s) => [s.location.line, []]));
  for (const c of doc.comments ?? []) {
    const owner = starts.filter((l) => l <= c.location.line).pop();
    if (owner != null) comments.get(owner).push(c.text.trim());
  }
  return scenarios.map((s) => ({
    file: rel(file),
    line: s.location.line,
    name: s.name,
    tags: s.tags.map((t) => t.name),
    comments: comments.get(s.location.line),
  }));
}

export function check(root = ROOT) {
  base = root;
  const errors = [];
  const err = (where, msg) => errors.push(`${where}: ${msg}`);

  const featureFiles = walk(join(root, 'spec'), (n) => n.endsWith('.feature'));
  const scenarios = [];
  for (const f of featureFiles) {
    try {
      scenarios.push(...parseFeature(f));
    } catch (e) {
      err(rel(f), `Gherkin として読めません（${e.message.split('\n')[0]}）`);
    }
  }

  // 1〜3：タグと問い
  const ids = new Map(); // ID → シナリオ
  for (const s of scenarios) {
    const where = `${s.file}:${s.line}「${s.name}」`;
    const status = s.tags.filter((t) => STATUS_TAGS.includes(t));
    if (status.length !== 1) err(where, `状態のタグ（${STATUS_TAGS.join('・')}）はちょうど1つにしてください（今: ${status.join(' ') || 'なし'}）`);
    const idTags = s.tags.filter((t) => ID_RE.test(t));
    if (idTags.length !== 1) {
      err(where, `ID のタグ（@DISPATCH-001 の形）はちょうど1つにしてください（今: ${idTags.join(' ') || 'なし'}）`);
      continue;
    }
    const id = idTags[0].slice(1);
    if (ids.has(id)) err(where, `ID ${id} はすでに ${ids.get(id).file}:${ids.get(id).line} で使われています（ID は使い回さない）`);
    else ids.set(id, s);
    s.id = id;
    s.status = status[0];
    if ((s.status === '@ready' || s.status === '@done') && s.comments.some((c) => c.startsWith('# 問い:'))) {
      err(where, '`# 問い:` が残っているシナリオは @ready・@done にできません');
    }
  }

  // テストに出てくる ID
  const prefixes = new Set([...ids.keys()].map((id) => id.replace(/-\d+$/, '')));
  const testFiles = TEST_DIRS.flatMap((d) => walk(join(root, d), (n) => TEST_FILE_RE.test(n)));
  const inTests = new Map(); // ID → テストのファイル
  for (const f of testFiles) {
    const text = readFileSync(f, 'utf8');
    for (const m of text.matchAll(ID_IN_TEXT_RE)) {
      const id = `${m[1]}-${m[2]}`;
      if (!inTests.has(id)) inTests.set(id, rel(f));
    }
  }

  // 4：実装済み・バグのシナリオにテストがあるか
  for (const s of scenarios) {
    if (!s.id || !(s.status === '@done' || s.status === '@バグ')) continue;
    if (inTests.has(s.id)) continue;
    if (s.tags.includes('@実機') && s.comments.some((c) => c.startsWith('# 記録:'))) continue;
    if (s.status === '@バグ' && s.comments.some((c) => c.startsWith('# Issue:'))) continue;
    err(`${s.file}:${s.line}「${s.name}」`, `${s.status} の ${s.id} を確かめるテストがありません（テストの名前に ${s.id} を入れてください）`);
  }

  // 5：テストが仕様にない ID を使っていないか
  for (const [id, file] of inTests) {
    if (prefixes.has(id.replace(/-\d+$/, '')) && !ids.has(id)) err(file, `仕様にない ID ${id} を使っています`);
  }

  // 6：状態遷移表の [ID]
  const tables = walk(join(root, 'spec'), (n, p) => n.endsWith('.md') && rel(p).includes('/states/'));
  for (const f of tables) {
    const text = readFileSync(f, 'utf8');
    for (const m of text.matchAll(/\[([A-Z][A-Z0-9-]*-\d{3,})\]/g)) {
      if (!ids.has(m[1])) err(rel(f), `表の [${m[1]}] に対応するシナリオがありません`);
    }
  }

  return { errors, scenarios: scenarios.length, testFiles: testFiles.length };
}

// コマンドとして実行されたとき
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { errors, scenarios, testFiles } = check();
  console.log(`仕様とテストの対応: シナリオ ${scenarios} 件、テストのファイル ${testFiles} 件`);
  if (errors.length) {
    console.error(`\n${errors.length} 件の問題があります:\n` + errors.map((e) => `  - ${e}`).join('\n'));
    process.exit(1);
  }
  console.log('問題はありません');
}
