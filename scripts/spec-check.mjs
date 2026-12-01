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
//   8. Feature の見出しの下に「目的:」「範囲外:」「状態遷移表:」の行が1つずつあり、中身が空でない。
//      「状態遷移表:」には、表のパス（spec/…/states/….md。1行に並べていくつでも）か、「なし」（理由を添えてよい）を書く。
//      パスの表は実在する。.feature に Feature が無いのも落とす
//
// 確かめること（警告だけ）
//   9. どのシナリオにも Given がある。README 6章では @ready の条件だが、今の spec/ に Given の無い @done（DISPATCH-035・122 など）が
//      あるので、仕様を直すまでの間は警告にとどめる
//  10. 状態遷移表を指す Feature のシナリオの ID が、その表に1回も出てこない
//      （同時に起きる操作など、表に書けないシナリオがあるので落とさない。spec/README.md の 5章）。
//      表のファイルの「表に書けないこと」などの本文（「## 表」の節の外）に [ID] を書けば、表に書けないと認めたものとして警告しない。
//      別の表に出てくるときは、その表を教える
//  11. `？？？` が残る表を指す Feature に、@ready・@done のシナリオがある（表ごとに1件にまとめる）
//      （README 6章の「関わるマスがすべて埋まっている」は、どのマスがその機能に関わるかを機械で決められないので落とさない）
//
// 状態遷移表として読むのは、表のファイルの「## 表」の節にある表だけ（その節が無ければファイルの中の全部の表）。
// 「## 出来事」の表などは読まない。`？？？` は全角・半角（???）のどちらも数える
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
  const duplicated = [];
  for (const line of description.split('\n')) {
    const m = line.trim().match(/^(目的|範囲外|状態遷移表)\s*[:：]\s*(.*)$/);
    if (!m) continue;
    if (m[1] in header) duplicated.push(m[1]);
    else header[m[1]] = m[2].trim();
  }
  return { header, duplicated };
}

// 「状態遷移表:」の値から表のパスを取り出す。「なし」で始まるときはパスを探さない
const TABLE_PATH_RE = /^spec\/.+\/states\/[^/]+\.md$/;
function tablePaths(value) {
  if (value.startsWith('なし')) return { none: true, paths: [], bad: [] };
  const words = value.split(/[\s、，,]+/).filter(Boolean);
  const paths = words.filter((w) => TABLE_PATH_RE.test(w));
  const bad = words.filter((w) => w.endsWith('.md') && !TABLE_PATH_RE.test(w));
  return { none: false, paths, bad };
}

// ---------------------------------------------------------------
// 状態遷移表を読む。Markdown の表の行ごとに、1列目を状態、見出しの行を出来事とみなす
// ---------------------------------------------------------------
const UNKNOWN_RE = /？？？|\?\?\?/;
const CELL_ID_RE = /\[([A-Z][A-Z0-9-]*-\d{3,})\]/g;
function parseStateTable(text) {
  const lines = text.split(/\r?\n/);
  // 「## 表」の節だけを読む（その節が無ければ全部）
  const start = lines.findIndex((l) => /^##\s+表\s*$/.test(l.trim()));
  let end = lines.length;
  if (start >= 0) {
    const next = lines.findIndex((l, i) => i > start && /^##\s/.test(l.trim()));
    if (next >= 0) end = next;
  }
  const ids = new Set();
  const noteIds = new Set(); // 「## 表」の節の外の本文に書いた [ID]（表に書けないと認めたもの）
  const rows = []; // { state, ids: Set, unknown: [出来事] }
  let header = null;
  lines.forEach((line, i) => {
    const inTable = start < 0 || (i > start && i < end);
    if (!inTable) {
      header = null;
      if (start >= 0 && i > start) for (const m of line.matchAll(CELL_ID_RE)) noteIds.add(m[1]);
      return;
    }
    if (!line.trim().startsWith('|')) {
      header = null;
      return;
    }
    // `\|` はマスの中の文字なので、区切りにしない
    const cells = line.trim().replace(/^\||\|$/g, '').split(/(?<!\\)\|/).map((c) => c.trim());
    if (!header) {
      header = cells;
      return;
    }
    if (cells.every((c) => /^:?-+:?$/.test(c))) return;
    const row = { state: cells[0], ids: new Set(), unknown: [] };
    cells.slice(1).forEach((cell, j) => {
      for (const m of cell.matchAll(CELL_ID_RE)) {
        row.ids.add(m[1]);
        ids.add(m[1]);
      }
      if (UNKNOWN_RE.test(cell)) row.unknown.push(header[j + 1] ?? `${j + 2}列目`);
    });
    rows.push(row);
  });
  return { ids, noteIds, rows };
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
      else err(rel(f), 'Feature がありません（1つのファイルに Feature は1つ。spec/README.md の 4.1）');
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
  //    （README 6章では @ready の条件だが、今の spec/ に Given の無い @done があるので、仕様を直すまでの間は警告）
  for (const s of scenarios) {
    const where = `${s.file}:${s.line}「${s.name}」`;
    const missing = ['When', 'Then'].filter((k) => !s.stepKinds.has(k));
    if (missing.length) err(where, `${missing.join('・')} がありません（Given・When・Then をそろえてください）`);
    if (!s.stepKinds.has('Given')) warn(where, 'Given がありません（spec/README.md の 6章。@ready・@done にするなら書いてください）');
  }

  // 8：Feature の見出しの下の行
  const stateTables = new Map(); // 表のパス → 読んだ表（無ければ null）
  for (const ft of features) {
    const where = `${ft.file}:${ft.line}「${ft.name}」`;
    const { header, duplicated } = featureHeader(ft.description);
    const missing = HEADER_KEYS.filter((k) => !(k in header));
    if (missing.length) err(where, `Feature の下に ${missing.map((k) => `「${k}:」`).join('')} の行がありません（spec/README.md の 4.1）`);
    for (const k of duplicated) err(where, `「${k}:」の行が2つあります（1行にまとめてください。表のパスは1行に並べて書く）`);
    for (const k of HEADER_KEYS) if (k in header && !header[k]) err(where, `「${k}:」の中身が空です`);
    ft.tables = [];
    if (!header['状態遷移表']) continue;
    const { none, paths, bad } = tablePaths(header['状態遷移表']);
    for (const b of bad) err(where, `「状態遷移表:」の ${b} は状態遷移表のパスではありません（spec/…/states/….md）`);
    if (!none && !paths.length && !bad.length) {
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
  const allTables = new Map(tables.map((f) => [rel(f), parseStateTable(readFileSync(f, 'utf8'))]));
  for (const s of scenarios) {
    if (!s.id || !s.feature?.tables?.length) continue;
    if (s.feature.tables.some((t) => t.ids.has(s.id) || t.noteIds.has(s.id))) continue;
    const listed = s.feature.tables.map((t) => t.path).join('・');
    const elsewhere = [...allTables].filter(([p, t]) => t.ids.has(s.id) && !s.feature.tables.some((ft) => ft.path === p)).map(([p]) => p);
    warn(
      `${s.file}:${s.line}「${s.name}」`,
      elsewhere.length
        ? `${s.id} は ${elsewhere.join('・')} にありますが、Feature の「状態遷移表:」（${listed}）には入っていません`
        : `${s.id} が状態遷移表（${listed}）に出てきません（表に書けないシナリオなら、表のファイルの「表に書けないこと」に [${s.id}] を書いてください）`,
    );
  }

  // 11：？？？ が残る表を指す Feature の @ready・@done（警告。表ごとに1件）
  const byTable = new Map(); // 表のパス → { unknown, features: [] }
  for (const ft of features) {
    for (const t of ft.tables) {
      const unknown = t.rows.flatMap((r) => r.unknown.map((ev) => `${r.state}×${ev}`));
      if (!unknown.length) continue;
      const decided = scenarios.filter((s) => s.feature === ft && s.id && (s.status === '@ready' || s.status === '@done')).length;
      if (!decided) continue;
      if (!byTable.has(t.path)) byTable.set(t.path, { unknown, features: [] });
      byTable.get(t.path).features.push(`${ft.file}（@ready・@done が ${decided} 件）`);
    }
  }
  for (const [path, { unknown, features: fs }] of byTable) {
    warn(path, `？？？ が残っています（${unknown.join('、')}）。この表を指す ${fs.join('、')} に関わるマスなら、決めてください（spec/README.md の 6章）`);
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
