// シナリオのテスト（npm run test:scenarios -w backend。docs/architecture.md の 16章）。
// 外の窓口（HTTP の API・MQTT のメッセージ・DB）だけを通し、本物の PostgreSQL と Mosquitto で確かめる。
// DB とブローカーは Testcontainers で毎回使い捨てのものを立てる（test/support/globalSetup.ts）
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/scenarios/**/*.test.ts'],
    environment: 'node',
    globalSetup: ['./test/support/globalSetup.ts'],
    setupFiles: ['./test/support/setupEnv.ts'],
    // DB とブローカーを全部のファイルで分け合うので、1ファイルずつ回す
    fileParallelism: false,
    testTimeout: 30000,
    hookTimeout: 60000,
    // backend の記録（console）は、落ちたテストの分だけ出す
    silent: 'passed-only',
    env: { JWT_SECRET: 'scenario-test-secret' },
  },
});
