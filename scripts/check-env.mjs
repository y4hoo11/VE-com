// テストや build を始めるときに、手元の環境が今のコードより古くないかを確かめ、古ければ知らせる。
// 知らせるだけで、止めない・書き換えない（作り直すと dist が消え、動いている開発用のサーバーが落ちるため）。CI では何も言わない。
//   - 入っているパッケージが package-lock.json と違う → npm i
//   - domain の作り済みのファイル（packages/domain/dist）が、ソースより古い → domain を作り直す
// 使い方：node scripts/check-env.mjs（いつも 0 で終わる）。Vitest の globalSetup にも使う（frontend・backend の vitest の設定）
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

/** フォルダの中で、いちばん新しいファイルの更新時刻 [ms]。無ければ 0 */
function newest(dir, keep = () => true) {
  if (!existsSync(dir)) return 0;
  let t = 0;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) t = Math.max(t, newest(p, keep));
    else if (keep(e.name)) t = Math.max(t, statSync(p).mtimeMs);
  }
  return t;
}

/** package-lock.json にあるのに、入っていない・版が違うパッケージ（その環境で入れないもの＝optional は見ない） */
function missingPackages(root) {
  const lockPath = join(root, 'package-lock.json');
  if (!existsSync(lockPath)) return [];
  const installedPath = join(root, 'node_modules', '.package-lock.json');
  if (!existsSync(installedPath)) return ['（node_modules が無い）'];
  const want = JSON.parse(readFileSync(lockPath, 'utf8')).packages ?? {};
  const have = JSON.parse(readFileSync(installedPath, 'utf8')).packages ?? {};
  return Object.entries(want)
    .filter(([path, p]) => path.includes('node_modules/') && !p.link && !p.optional && !p.devOptional && !p.peer)
    .filter(([path, p]) => have[path]?.version !== p.version)
    .map(([path]) => path.slice(path.lastIndexOf('node_modules/') + 'node_modules/'.length));
}

/** 古いものと、最新にするコマンド。古くなければ空 */
export function staleReasons(root = ROOT) {
  const reasons = [];
  const missing = missingPackages(root);
  if (missing.length) {
    const names = missing.slice(0, 3).join('、') + (missing.length > 3 ? ` ほか ${missing.length - 3} 件` : '');
    reasons.push(`入っているパッケージが package-lock.json と違います（${names}）→ npm i`);
  }
  const domain = join(root, 'packages', 'domain');
  if (existsSync(join(domain, 'src'))) {
    const src = newest(join(domain, 'src'), (n) => n.endsWith('.ts') && !n.endsWith('.test.ts'));
    const dist = newest(join(domain, 'dist'));
    // 1 秒までの差は、同じときに作ったとみなす
    if (src > dist + 1000) {
      reasons.push('domain の作り済みのファイルが、ソースより古いです → npm run build -w @ve-con/domain（開発用のサーバーを動かしていれば、自動で作り直されます）');
    }
  }
  return reasons;
}

/** 古ければ知らせる。CI では何も言わない */
export function reportStale(root = ROOT, log = console.warn) {
  if (process.env.CI) return;
  const reasons = staleReasons(root);
  if (!reasons.length) return;
  log(['', '[環境の確かめ] 手元の環境が、今のコードより古いようです。このまま続けますが、最新にしてから回すと確かです', ...reasons.map((r) => `  - ${r}`), ''].join('\n'));
}

// Vitest の globalSetup として使うとき
export default function setup() {
  reportStale();
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) reportStale();
