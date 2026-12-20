// 初期データの管理者のパスワードの決め方（AUTH-013）の単体テスト。コマンドを動かして DB まで確かめるのは test/scenarios/auth/login.test.ts
import { expect, test } from 'vitest';
import { seedAdminPassword } from './seedAdmin';

test.each([
  { env: { SEED_ADMIN_PASSWORD: 'start-pass9' }, result: { kind: 'ok', password: 'start-pass9' } },
  { env: {}, result: { kind: 'ok', password: 'admin123' } },
  { env: { NODE_ENV: 'development', SEED_ADMIN_PASSWORD: '' }, result: { kind: 'ok', password: 'admin123' } },
  { env: { NODE_ENV: 'production', SEED_ADMIN_PASSWORD: 'start-pass9' }, result: { kind: 'ok', password: 'start-pass9' } },
  { env: { NODE_ENV: 'production' }, result: { kind: 'error', message: '初期の管理者のパスワードを SEED_ADMIN_PASSWORD で指定してください。' } },
  { env: { NODE_ENV: 'production', SEED_ADMIN_PASSWORD: '' }, result: { kind: 'error', message: '初期の管理者のパスワードを SEED_ADMIN_PASSWORD で指定してください。' } },
])('AUTH-013 指定があればそれ、無ければ開発では admin123、本番では止める（$env）', ({ env, result }) => {
  expect(seedAdminPassword(env)).toEqual(result);
});
