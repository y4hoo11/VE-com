// 本物の PostgreSQL を使うテスト（npm run test:db -w backend）。行ロックや、同時に起きた書き込みの動きを確かめる。
// TEST_DATABASE_URL の DB を毎回空にして使うので、開発用の DB を指さないこと。
// 手元: docker run -d --name ve_con_test_pg -e POSTGRES_USER=test -e POSTGRES_PASSWORD=test -e POSTGRES_DB=ve_test -p 5433:5432 postgres:15-alpine
//       DATABASE_URL=postgresql://test:test@127.0.0.1:5433/ve_test npx prisma migrate deploy
// Windows の Docker Desktop では、ホストから DB へのやりとりが遅く（1回 0.3〜0.5 秒）、トランザクションの時間切れで落ちることがある。CI（Linux）では1秒ほどで終わる
import { defineConfig } from 'vitest/config';

const url = process.env.TEST_DATABASE_URL;
if (!url) throw new Error('TEST_DATABASE_URL を指定してください（開発用の DB とは別の、空にしてよい DB）');

export default defineConfig({
  test: {
    include: ['src/**/*.db.test.ts'],
    environment: 'node',
    fileParallelism: false,
    testTimeout: 30000,
    env: { DATABASE_URL: url, JWT_SECRET: 'db-test-secret' },
  },
});
