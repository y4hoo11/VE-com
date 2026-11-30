// backend のテスト（Vitest）。node:test から移した（docs/architecture.md の 14章）
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['src/**/*.test.ts'],
    environment: 'node',
  },
});
