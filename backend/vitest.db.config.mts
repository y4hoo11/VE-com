// 本物の PostgreSQL を使うテスト（npm run test:db -w backend）。行ロックや、同時に起きた書き込みの動きを確かめる。
// DB は Testcontainers で毎回使い捨てのものを立てる（test/support/globalSetup.ts）。Docker が動いていればよい。開発用の DB には触れない
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['src/**/*.db.test.ts'],
    environment: 'node',
    globalSetup: ['./test/support/globalSetup.ts'],
    setupFiles: ['./test/support/setupEnv.ts'],
    fileParallelism: false,
    testTimeout: 30000,
    env: { JWT_SECRET: 'db-test-secret' },
  },
});
