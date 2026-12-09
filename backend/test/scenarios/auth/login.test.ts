// spec/auth/login.feature のシナリオ（docs/architecture.md の 16.1）。
// 12 時間たつこと（AUTH-004）と再起動（AUTH-012）は、本物の backend では起こせない。
// 期限・番号の判断は application の単体テスト（src/auth/application/auth.test.ts）で時計と番号を差し替えて確かめ、
// ここでは「そういうトークンが届いたら、外から何が見えるか」を、テストの側で署名したトークンで確かめる
import { expect, test } from 'vitest';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { Role } from '@prisma/client';
import { ApiClient, Screen, TEST_PASSWORD, eventually, givenVehicle, setupScenario, testDb } from '../../support';

const world = setupScenario();

const TANAKA_PASSWORD = 'tanaka-pass1';
const HOUR_S = 60 * 60;
const NOTICE = {
  EXPIRED: 'ログインの有効期限が切れました。もう一度ログインしてください',
  REPLACED: '別の端末でログインされたため、この端末はログアウトしました',
  RESTARTED: '運行管理システムが再起動したため、ログアウトしました。もう一度ログインしてください',
};

/** Background: 利用者「tanaka」（オペレーター、パスワード「tanaka-pass1」） */
async function givenTanaka() {
  return testDb().user.create({
    data: { username: 'tanaka', email: 'tanaka@example.test', passwordHash: bcrypt.hashSync(TANAKA_PASSWORD, 4), role: Role.OPERATOR },
  });
}

const login = (username: unknown, password: unknown) =>
  world.api.anonymous().post<{ success: boolean; token?: string; message?: string }>('/login', { username, password });

/** 端末で tanaka としてログインする */
async function loginTanaka(): Promise<ApiClient> {
  const res = await login('tanaka', TANAKA_PASSWORD);
  expect(res.status).toBe(200);
  return new ApiClient(world.api.baseUrl, res.body.token);
}

/** トークンの中の、ログインしてから期限までの長さ [秒] */
const lifetimeS = (token: string) => {
  const { iat, exp } = jwt.decode(token) as { iat: number; exp: number };
  return exp - iat;
};

/** 運行管理システムと同じ鍵で、テストの側でトークンを作る（期限を過ぎたログイン・再起動の前のログインの代わり） */
const signedToken = (userId: string, opts: { expSecondsFromNow: number; sid: string }) =>
  jwt.sign({ username: 'tanaka', role: 'OPERATOR', sid: opts.sid, exp: Math.floor(Date.now() / 1000) + opts.expSecondsFromNow }, process.env.JWT_SECRET!, {
    subject: userId,
  });

const rejections = () => world.devLog.records().filter((r) => r.event === 'LOGIN_REJECTED');

test('AUTH-001 正しいユーザー名とパスワードならログインさせ、そのログインを 12 時間有効にする', async () => {
  await givenTanaka();
  const res = await login('tanaka', TANAKA_PASSWORD);
  expect(res.status).toBe(200);
  expect(res.body).toMatchObject({ success: true, user: { username: 'tanaka', role: 'OPERATOR' } });
  const terminalA = new ApiClient(world.api.baseUrl, res.body.token);
  expect((await terminalA.get('/me')).body).toMatchObject({ user: { username: 'tanaka', role: 'OPERATOR' } });
  expect(lifetimeS(res.body.token!)).toBe(12 * HOUR_S);
});

test.each([
  { value: '1', accepted: true, result: '1' },
  { value: '72', accepted: true, result: '72' },
  { value: '0', accepted: false, result: '12' },
  { value: '73', accepted: false, result: '12' },
])('AUTH-007 管理者が、ログインが有効な時間を $value 時間にしようとすると、$result 時間になる', async ({ value, accepted, result }) => {
  const admin = await world.api.loginAs('ADMIN');
  const res = await admin.post('/settings/direct', { key: 'loginHours', value, signature: TEST_PASSWORD });
  expect(res.status).toBe(accepted ? 201 : 400);
  expect((await admin.get<{ values: Record<string, string> }>('/settings')).body.values.loginHours).toBe(result);
});

test('SETTINGS-104 ログインが有効な時間を 1 時間に変えても、ログインしている端末はそのまま使え、次のログインから 1 時間になる', async () => {
  await givenTanaka();
  const before = await loginTanaka();
  const admin = await world.api.loginAs('ADMIN');
  expect((await admin.post('/settings/direct', { key: 'loginHours', value: '1', signature: TEST_PASSWORD })).status).toBe(201);
  expect((await before.get('/tasks')).status).toBe(200);
  expect(lifetimeS(before.token!)).toBe(12 * HOUR_S);
  expect(lifetimeS((await loginTanaka()).token!)).toBe(1 * HOUR_S);
});

test.each([
  ['ユーザー名（登録されていない）', 'sato', TANAKA_PASSWORD],
  ['パスワード', 'tanaka', 'wrong-pass1'],
])('AUTH-002 %s が違っても、同じ文で断り、ログインさせない', async (_label, username, password) => {
  await givenTanaka();
  const res = await login(username, password);
  expect(res.status).toBe(401);
  expect(res.body).toEqual({ success: false, message: 'ユーザー名またはパスワードが違います' });
});

test.each([
  ['ユーザー名', '', TANAKA_PASSWORD],
  ['ユーザー名（空白だけ）', '   ', TANAKA_PASSWORD],
  ['パスワード', 'tanaka', ''],
])('AUTH-003 運行管理システムは、%s が空なら、同じ文で断り、ログインさせない', async (_label, username, password) => {
  await givenTanaka();
  const res = await login(username, password);
  expect(res.status).toBe(400);
  expect(res.body).toEqual({ success: false, message: 'ユーザー名とパスワードを入力してください' });
});

test('AUTH-004 期限を過ぎたログインで操作したら、断り、期限が切れたと知らせ、開発者向けの記録に理由を残す', async () => {
  const tanaka = await givenTanaka();
  await loginTanaka(); // 運行管理システムはこの利用者のログインを覚えている。期限だけが過ぎている
  const expired = new ApiClient(world.api.baseUrl, signedToken(tanaka.id, { expSecondsFromNow: -60, sid: 'old' }));
  const res = await expired.get('/tasks');
  expect(res.status).toBe(401);
  expect(res.body).toEqual({ error: NOTICE.EXPIRED, notice: NOTICE.EXPIRED });
  expect(rejections()).toMatchObject([{ level: 'info', userId: tanaka.id, detail: { reason: 'EXPIRED', via: 'http' } }]);
});

test('AUTH-005 ログイン中に役割を閲覧者に変えられたら、リアルタイムの接続を切り、次の操作から閲覧者として断る', async () => {
  const tanaka = await givenTanaka();
  const terminalA = await loginTanaka();
  const screenA = await Screen.connect(world.api.baseUrl, terminalA.token!);
  try {
    const admin = await world.api.loginAs('ADMIN');
    expect((await admin.patch(`/users/${tanaka.id}`, { role: 'VIEWER' })).status).toBe(200);
    await eventually(() => expect(screenA.connected).toBe(false));
    const res = await terminalA.post('/tasks', { title: '運ぶ', targetLocation: 'Dock-B' });
    expect(res.status).toBe(403);
    expect(res.body).toEqual({ error: 'この操作を行う権限がありません' });
  } finally {
    screenA.close();
  }
});

test('AUTH-010 同じ利用者が別の端末でログインしたら、前の端末を切って知らせ、前の端末の操作は、別の端末でログインされたと知らせて断る', async () => {
  const tanaka = await givenTanaka();
  const terminalA = await loginTanaka();
  const screenA = await Screen.connect(world.api.baseUrl, terminalA.token!);
  try {
    const terminalB = await loginTanaka();
    expect((await terminalB.get('/tasks')).status).toBe(200);
    await screenA.waitForEvent('session:replaced');
    await eventually(() => expect(screenA.connected).toBe(false));
    const res = await terminalA.get('/tasks');
    expect(res.status).toBe(401);
    expect(res.body).toEqual({ error: NOTICE.REPLACED, notice: NOTICE.REPLACED });
    expect(await Screen.refused(world.api.baseUrl, terminalA.token!)).toEqual({ message: 'unauthorized', data: { notice: NOTICE.REPLACED } });
    expect(rejections()).toMatchObject([
      { userId: tanaka.id, detail: { reason: 'REPLACED', via: 'http' } },
      { userId: tanaka.id, detail: { reason: 'REPLACED', via: 'socket' } },
    ]);
  } finally {
    screenA.close();
  }
});

test('AUTH-011 手動操縦中の利用者が別の端末からログインしようとしたら、断り、前の端末の手動操縦を続けさせる', async () => {
  await givenTanaka();
  await givenVehicle({ id: 'A011' });
  const terminalA = await loginTanaka();
  const screenA = await Screen.connect(world.api.baseUrl, terminalA.token!);
  try {
    expect(await screenA.emit('manual_drive_start', { vehicleId: 'A011' })).toEqual({ ok: true });
    const res = await login('tanaka', TANAKA_PASSWORD);
    expect(res.status).toBe(409);
    expect(res.body).toEqual({
      success: false,
      message: 'このアカウントは別の端末で手動操縦中のため、いまはログインできません。操縦を終えてからログインしてください',
    });
    expect((await terminalA.get('/tasks')).status).toBe(200);
    expect(await screenA.emit('manual_drive', { vehicleId: 'A011', linear: 0.1, angular: 0 })).toEqual({ ok: true });
  } finally {
    await screenA.emit('manual_drive_end', { vehicleId: 'A011' }).catch(() => undefined);
    screenA.close();
  }
});

test('AUTH-012 再起動の前のログイン（運行管理システムが覚えていないログイン）で操作したら、断り、再起動したと知らせる', async () => {
  const tanaka = await givenTanaka(); // このテストの backend では、まだ一度もログインしていない＝再起動のあとと同じ
  const beforeRestart = signedToken(tanaka.id, { expSecondsFromNow: 11 * HOUR_S, sid: 'before-restart' });
  const res = await new ApiClient(world.api.baseUrl, beforeRestart).get('/tasks');
  expect(res.status).toBe(401);
  expect(res.body).toEqual({ error: NOTICE.RESTARTED, notice: NOTICE.RESTARTED });
  expect(await Screen.refused(world.api.baseUrl, beforeRestart)).toEqual({ message: 'unauthorized', data: { notice: NOTICE.RESTARTED } });
  expect(rejections().map((r) => r.detail)).toEqual([
    { reason: 'RESTARTED', via: 'http' },
    { reason: 'RESTARTED', via: 'socket' },
  ]);
});
