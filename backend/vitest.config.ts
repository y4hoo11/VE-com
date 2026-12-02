// backend の単体テスト（Vitest。src/**/*.test.ts）。node:test から移した（docs/architecture.md の 14章）
// 本物の DB とブローカーを使うシナリオのテスト（test/scenarios）は、ここでは回さない（vitest.scenarios.config.mts）
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['src/**/*.test.ts'],
    environment: 'node',
    // 認証のミドルウェアを読み込むテストを書いたときのため。CI には backend/.env が無いので、ここで渡す
    env: { JWT_SECRET: 'unit-test-secret' },
  },
});
