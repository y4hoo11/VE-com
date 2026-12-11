// spec/auth/login.feature のシナリオのテスト。外の窓口（HTTP の API・DB）だけを通す（docs/architecture.md の 16.1）
//
// ログインが有効な時間は、トークン（JWT）の中身の exp − iat で確かめる。
// 書いていないもの（@ready のまま）：AUTH-002〜005・010〜013（今のコードのまま。テストはまだ無い）
import { expect, test } from 'vitest';
import { setupScenario, TEST_PASSWORD, type ApiClient } from '../../support';

const world = setupScenario();

/** トークンが有効な長さ（秒） */
function tokenSeconds(as: ApiClient): number {
  const payload = JSON.parse(Buffer.from(as.token!.split('.')[1], 'base64url').toString()) as { iat: number; exp: number };
  return payload.exp - payload.iat;
}

const loginHoursOf = async (as: ApiClient) => (await as.get<{ values: Record<string, string> }>('/settings')).body.values.loginHours;

test('AUTH-001 正しいユーザー名とパスワードならログインさせ、そのログインを、ログインが有効な時間（既定 12 時間）のあいだ有効にする', async () => {
  const tanaka = await world.api.loginAs('OPERATOR', 'tanaka');

  // そのあとの操作を「tanaka」（オペレーター）として行う
  expect(tanaka.user).toMatchObject({ username: 'tanaka', role: 'OPERATOR' });
  expect((await tanaka.get('/settings')).status).toBe(200);
  expect(tokenSeconds(tanaka)).toBe(12 * 60 * 60);
});

test.each([
  { value: '1', result: '1' },
  { value: '72', result: '72' },
  { value: '0', result: '12', error: 'ログインが有効な時間は 1〜72 の範囲で入力してください' },
  { value: '73', result: '12', error: 'ログインが有効な時間は 1〜72 の範囲で入力してください' },
])('AUTH-007 管理者は、ログインが有効な時間を 1〜72 時間で変えられ、範囲の外は断る（$value 時間）', async ({ value, result, error }) => {
  const admin = await world.api.loginAs('ADMIN', 'admin');

  const res = await admin.post('/settings/direct', { key: 'loginHours', value, signature: TEST_PASSWORD });

  if (error) expect({ status: res.status, body: res.body }).toEqual({ status: 400, body: { error } });
  else expect(res.status).toBe(201);
  expect(await loginHoursOf(admin)).toBe(result);
});
