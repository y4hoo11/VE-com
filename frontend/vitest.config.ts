// frontend のテスト（Vitest）。画面の設定（vite.config.ts）をそのまま使う（docs/architecture.md の 14章）
// 画面の部品は jsdom の上で Testing Library を使って描く（src/test-setup.ts）
// domain は、作り済みのファイル（packages/domain/dist）ではなく、元のソースから読む。
// dist は npm install・npm run dev のときにしか作り直されないので、pull したあとにテストだけを回すと、古い domain で落ちるため
// （2026-12-11、模様の表が無い古い dist で markerSheet.test.ts がファイルごと落ちた）。画面の build と開発用のサーバーは、今までどおり dist を読む
import { fileURLToPath } from 'node:url';
import { defineConfig, mergeConfig } from 'vitest/config';
import viteConfig from './vite.config';

export default mergeConfig(
  viteConfig,
  defineConfig({
    resolve: { alias: { '@ve-con/domain': fileURLToPath(new URL('../packages/domain/src/index.ts', import.meta.url)) } },
    test: {
      include: ['src/**/*.test.{ts,tsx}'],
      environment: 'jsdom',
      setupFiles: ['./src/test-setup.ts'],
      // 始める前に、手元の環境が古くないかを確かめ、古ければ知らせる（止めない。scripts/check-env.mjs）
      globalSetup: ['../scripts/check-env.mjs'],
    },
  }),
);
