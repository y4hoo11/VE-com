#!/usr/bin/env node
// 仕様とテストの対応を確かめる（docs/architecture.md の 15章の 3）。
//   node scripts/spec-check.mjs        … 問題があれば一覧を出して終了コード 1。警告は出すだけで落とさない
//
// 確かめること（落とす）
//   1. どのシナリオにも、状態のタグ（@未確認・@ready・@done・@バグ）がちょうど1つある
//   2. どのシナリオにも、ID のタグ（@DISPATCH-001 の形）がちょうど1つあり、ID は使い回されていない
//   3. `# 問い:` が残ったシナリオが @ready・@done になっていない
//   4. @done・@バグ のシナリオの ID が、どれかのテストの中にある
//      （@実機 は `# 記録:`、再現が安定しない @バグ は `# Issue:` のコメントで代えてよい）
//   5. テストが、仕様にない ID を使っていない（仕様で使っている ID の頭の部分に限って調べる）
//   6. 状態遷移表（spec/**/states/*.md）の [ID] が、シナリオにある
//   7. どのシナリオにも When・Then がある（Background の手順も含める。And・But・* は直前と同じ扱い）
//   8. Feature の見出しの下に「目的:」「範囲外:」「状態遷移表:」の行がある。
//      「状態遷移表:」には表のパス（いくつでも）か「なし」を書く。パスの表は実在する
//
// 確かめること（警告だけ）
//   9. どのシナリオにも Given がある（「存在しないタスクを取り消す」のように前提が無いシナリオがあるので落とさない）
//  10. 状態遷移表を指す Feature のシナリオの ID が、その表に1回も出てこない
//      （同時に起きる操作など、表に書けないシナリオがあるので落とさない。spec/README.md の 5章）
//  11. `？？？` が残る表を指す Feature に、@ready・@done のシナリオがある
//      （README 6章の「関わるマスがすべて埋まっている」は、どのマスがその機能に関わるかを機械で決められないので落とさない）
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
const TEST_DIRS = ['backend/src', 'frontend/src', 'edge_ai', 'esp32_firmware/test_host'];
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
  const backgroundSteps = new Map(); // シナリオ → 前に付く Background の手順
  const collect = (children, before) => {
    let steps = before;
    for (const c of children ?? []) {
      if (c.background) steps = [...before, ...c.background.steps];
      if (c.scenario) {
        scenarios.push(c.scenario);
        backgroundSteps.set(c.scenario, steps);
      }
      if (c.rule) collect(c.rule.children, steps);
    }
  };
  collect(doc.feature?.children, []);
  // コメントを、そのコメントより前で一番近いシナリオに付ける
  const starts = scenarios.map((s) => s.location.line).sort((a, b) => a - b);
  const comments = new Map(scenarios.map((s) => [s.location.line, []]));
  for (const c of doc.comments ?? []) {
    const owner = starts.filter((l) => l <= c.location.line).pop();
    if (owner != null) comments.get(owner).push(c.text.trim());
  }
  const feature = doc.feature && {
    file: rel(file),
    line: doc.feature.location.line,
    name: doc.feature.name,
    description: doc.feature.description ?? '',
  };
  return {
    feature,
    scenarios: scenarios.map((s) => ({
      file: rel(file),
      line: s.location.line,
      name: s.name,
      tags: s.tags.map((t) => t.name),
      comments: comments.get(s.location.line),
      stepKinds: stepKinds([...backgroundSteps.get(s), ...s.steps]),
      feature,
    })),
  };
}

// 手順の種類（Given・When・Then）を集める。And・But・* は直前の種類とみなす
const KIND = { Context: 'Given', Action: 'When', Outcome: 'Then' };
function stepKinds(steps) {
  const kinds = new Set();
  let last;
  for (const step of steps) {
    last = KIND[step.keywordType] ?? last;
    if (last) kinds.add(last);
  }
  return kinds;
}

// ---------------------------------------------------------------
// Feature の見出しの下の行（目的・範囲外・状態遷移表）
// ---------------------------------------------------------------
const HEADER_KEYS = ['目的', '範囲外', '状態遷移表'];
function featureHeader(description) {
  const header = {};
  for (const line of description.split('\n')) {
    const m = line.trim().match(/^(目的|範囲外|状態遷移表)[:：]\s*(.*)$/);
    if (m && !(m[1] in header)) header[m[1]] = m[2].trim();
  }
  return header;
}

// ---------------------------------------------------------------
// 状態遷移表を読む。Markdown の表の行ごとに、1列目を状態、見出しの行を出来事とみなす
// ---------------------------------------------------------------
function parseStateTable(text) {
  const ids = new Set();
  const rows = []; // { state, ids: Set, unknown: [出来事] }
  let header = null;
  for (const line of text.split('\n')) {
    if (!line.trim().startsWith('|')) {
      header = null;
      continue;
    }
    const cells = line.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
    if (!header) {
      header = cells;
      continue;
    }
    if (cells.every((c) => /^:?-+:?$/.test(c))) continue;
    const row = { state: cells[0], ids: new Set(), unknown: [] };
    cells.slice(1).forEach((cell, i) => {
      for (const m of cell.matchAll(/\[([A-Z][A-Z0-9-]*-\d{3,})\]/g)) {
        row.ids.add(m[1]);
        ids.add(m[1]);
      }
      if (cell.includes('？？？')) row.unknown.push(header[i + 1] ?? `${i + 2}列目`);
    });
    rows.push(row);
  }
  return { ids, rows };
}

export function check(root = ROOT) {
  base = root;
  const errors = [];
  const warnings = [];
  const err = (where, msg) => errors.push(`${where}: ${msg}`);
  const warn = (where, msg) => warnings.push(`${where}: ${msg}`);

  const featureFiles = walk(join(root, 'spec'), (n) => n.endsWith('.feature'));
  const scenarios = [];
  const features = [];
  for (const f of featureFiles) {
    try {
      const parsed = parseFeature(f);
      if (parsed.feature) features.push(parsed.feature);
      scenarios.push(...parsed.scenarios);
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

  // 7・9：Given・When・Then。When・Then が無ければ落とす。Given だけが無いのは警告
  //    （「存在しないタスクを取り消す」のように、前提が何も無いシナリオが今の spec/ にあるため）
  for (const s of scenarios) {
    const where = `${s.file}:${s.line}「${s.name}」`;
    const missing = ['When', 'Then'].filter((k) => !s.stepKinds.has(k));
    if (missing.length) err(where, `${missing.join('・')} がありません（Given・When・Then をそろえてください）`);
    if (!s.stepKinds.has('Given')) warn(where, 'Given がありません（前提が何も無いシナリオでなければ、Given を書いてください）');
  }

  // 8：Feature の見出しの下の行
  const stateTables = new Map(); // 表のパス → 読んだ表（無ければ null）
  for (const ft of features) {
    const where = `${ft.file}:${ft.line}「${ft.name}」`;
    const header = featureHeader(ft.description);
    const missing = HEADER_KEYS.filter((k) => !(k in header));
    if (missing.length) err(where, `Feature の下に ${missing.map((k) => `「${k}:」`).join('')} の行がありません（spec/README.md の 4.1）`);
    ft.tables = [];
    if (!('状態遷移表' in header)) continue;
    const paths = header['状態遷移表'].match(/[\w./-]+\.md/g) ?? [];
    if (!paths.length && !header['状態遷移表'].startsWith('なし')) {
      err(where, '「状態遷移表:」には表のパス（spec/…/states/….md）か「なし」を書いてください');
    }
    for (const p of paths) {
      if (!stateTables.has(p)) {
        let table = null;
        try {
          table = parseStateTable(readFileSync(join(root, p), 'utf8'));
        } catch {
          // 無い表は下で知らせる
        }
        stateTables.set(p, table);
      }
      if (stateTables.get(p)) ft.tables.push({ path: p, ...stateTables.get(p) });
      else err(where, `「状態遷移表:」の ${p} がありません`);
    }
  }

  // 10：表を持つ Feature のシナリオが、その表に出てくるか（警告）
  for (const s of scenarios) {
    if (!s.id || !s.feature?.tables?.length) continue;
    if (s.feature.tables.some((t) => t.ids.has(s.id))) continue;
    warn(`${s.file}:${s.line}「${s.name}」`, `${s.id} が状態遷移表（${s.feature.tables.map((t) => t.path).join('・')}）に出てきません（表に書けないシナリオなら、そのままでよい）`);
  }

  // 11：？？？ が残る表を指す Feature の @ready・@done（警告）
  for (const ft of features) {
    for (const t of ft.tables) {
      const unknown = t.rows.flatMap((r) => r.unknown.map((ev) => `${r.state}×${ev}`));
      if (!unknown.length) continue;
      const decided = scenarios.filter((s) => s.feature === ft && s.id && (s.status === '@ready' || s.status === '@done')).map((s) => s.id);
      if (!decided.length) continue;
      warn(
        `${ft.file}:${ft.line}「${ft.name}」`,
        `${t.path} に ？？？ が残っています（${unknown.join('、')}）。この機能に関わるマスなら、@ready・@done の ${decided.join('・')} の前に決めてください（spec/README.md の 6章）`,
      );
    }
  }

  return { errors, warnings, scenarios: scenarios.length, testFiles: testFiles.length };
}

// コマンドとして実行されたとき
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { errors, warnings, scenarios, testFiles } = check();
  console.log(`仕様とテストの対応: シナリオ ${scenarios} 件、テストのファイル ${testFiles} 件`);
  if (warnings.length) {
    console.log(`\n${warnings.length} 件の警告（落とさない）:\n` + warnings.map((w) => `  - ${w}`).join('\n'));
  }
  if (errors.length) {
    console.error(`\n${errors.length} 件の問題があります:\n` + errors.map((e) => `  - ${e}`).join('\n'));
    process.exit(1);
  }
  console.log('問題はありません');
}
