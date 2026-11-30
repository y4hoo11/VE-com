// frontend のテスト（Vitest）。画面の設定（vite.config.ts）をそのまま使う（docs/architecture.md の 14章）
import { defineConfig, mergeConfig } from 'vitest/config';
import viteConfig from './vite.config';

export default mergeConfig(
  viteConfig,
  defineConfig({
    test: {
      include: ['src/**/*.test.{ts,tsx}'],
      environment: 'node',
      passWithNoTests: true, // まだテストが無い。段階2で足す
    },
  }),
);
