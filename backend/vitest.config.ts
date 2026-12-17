// backend の単体テスト（Vitest。src/**/*.test.ts）。node:test から移した（docs/architecture.md の 14章）
// 本物の DB とブローカーを使うシナリオのテスト（test/scenarios）は、ここでは回さない（vitest.scenarios.config.mts）
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

// 手元の環境を確かめるスクリプト。変異テスト（StrykerJS）は backend を .stryker-tmp/sandbox-*/ に写して回すので、
// そこから見た ../scripts にはファイルが無い。無いときは確かめずに進む（知らせるだけのものなので、飛ばしても困らない）
const CHECK_ENV = fileURLToPath(new URL('../scripts/check-env.mjs', import.meta.url));

export default defineConfig({
  test: {
    include: ['src/**/*.test.ts'],
    environment: 'node',
    // 始める前に、手元の環境が古くないかを確かめ、古ければ知らせる（止めない。scripts/check-env.mjs）
    globalSetup: existsSync(CHECK_ENV) ? [CHECK_ENV] : [],
    // 認証のミドルウェアを読み込むテストを書いたときのため。CI には backend/.env が無いので、ここで渡す
    env: { JWT_SECRET: 'unit-test-secret' },
  },
});
