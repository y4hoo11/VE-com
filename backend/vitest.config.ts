// backend のテスト（Vitest）。node:test から移した（docs/architecture.md の 14章）
// 本物の DB を使うテスト（*.db.test.ts）は、ここでは回さない（vitest.db.config.mts）
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['src/**/*.test.ts'],
    exclude: ['src/**/*.db.test.ts', 'node_modules/**'],
    environment: 'node',
    // 認証のミドルウェアを読み込むテストがある。CI には backend/.env が無いので、ここで渡す
    env: { JWT_SECRET: 'unit-test-secret' },
  },
});
