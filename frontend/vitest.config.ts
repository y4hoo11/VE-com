// frontend のテスト（Vitest）。画面の設定（vite.config.ts）をそのまま使う（docs/architecture.md の 14章）
// 画面の部品は jsdom の上で Testing Library を使って描く（src/test-setup.ts）
import { defineConfig, mergeConfig } from 'vitest/config';
import viteConfig from './vite.config';

export default mergeConfig(
  viteConfig,
  defineConfig({
    test: {
      include: ['src/**/*.test.{ts,tsx}'],
      environment: 'jsdom',
      setupFiles: ['./src/test-setup.ts'],
    },
  }),
);
