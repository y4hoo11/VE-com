// scripts/check-env.mjs のテスト（npm run test:scripts）
import { mkdtempSync, mkdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { reportStale, staleReasons } from './check-env.mjs';

let dir;
afterEach(() => {
  dir && rmSync(dir, { recursive: true, force: true });
  vi.unstubAllEnvs();
});

const lock = (pkgs) => JSON.stringify({ packages: { '': {}, ...pkgs } });
// 小さなリポジトリを一時フォルダに作る。時刻は [ファイル, 秒] で、その秒の更新時刻にする
function repo(files, times = []) {
  dir = mkdtempSync(join(tmpdir(), 'check-env-'));
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  for (const [path, sec] of times) utimesSync(join(dir, path), sec, sec);
  return dir;
}
const UP_TO_DATE = {
  'package-lock.json': lock({ 'node_modules/vite': { version: '7.0.0' } }),
  'node_modules/.package-lock.json': lock({ 'node_modules/vite': { version: '7.0.0' } }),
  'packages/domain/src/index.ts': '',
  'packages/domain/dist/esm/index.js': '',
};

test('最新なら、何も言わない', () => {
  const root = repo(UP_TO_DATE, [['packages/domain/src/index.ts', 1000], ['packages/domain/dist/esm/index.js', 2000]]);
  expect(staleReasons(root)).toEqual([]);
});

test('入っているパッケージの版が package-lock.json と違えば、npm i を勧める', () => {
  const root = repo({ ...UP_TO_DATE, 'package-lock.json': lock({ 'node_modules/vite': { version: '7.1.0' } }) });
  expect(staleReasons(root)).toEqual(['入っているパッケージが package-lock.json と違います（vite）→ npm i']);
});

test('その環境で入れないもの（optional）は、入っていなくても言わない', () => {
  const root = repo({ ...UP_TO_DATE, 'package-lock.json': lock({ 'node_modules/vite': { version: '7.0.0' }, 'node_modules/@rollup/rollup-linux-x64-gnu': { version: '4.0.0', optional: true } }) });
  expect(staleReasons(root)).toEqual([]);
});

test('domain のソースが作り済みのファイルより新しければ、作り直しを勧める', () => {
  const root = repo(UP_TO_DATE, [['packages/domain/src/index.ts', 5000], ['packages/domain/dist/esm/index.js', 2000]]);
  expect(staleReasons(root)).toEqual([expect.stringContaining('domain の作り済みのファイルが、ソースより古いです → npm run build -w @ve-con/domain')]);
});

test('知らせるだけで、CI では何も言わない', () => {
  const root = repo({ ...UP_TO_DATE, 'node_modules/.package-lock.json': lock({}) });
  const log = vi.fn();
  vi.stubEnv('CI', '');
  reportStale(root, log);
  expect(log).toHaveBeenCalledWith(expect.stringContaining('[環境の確かめ]'));
  log.mockClear();
  vi.stubEnv('CI', 'true');
  reportStale(root, log);
  expect(log).not.toHaveBeenCalled();
});
