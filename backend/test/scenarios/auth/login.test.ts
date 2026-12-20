// spec/auth/login.feature のシナリオのテスト。外の窓口（HTTP の API・画面の Socket.IO・DB）だけを通す（docs/architecture.md の 16.1）
//
// ログインが有効な時間は、トークン（JWT）の中身の exp − iat で確かめる。
// 12 時間たつこと（AUTH-004）と再起動（AUTH-012）は、本物の backend では起こせない。
// 期限・ログインの番号の判断は application の単体テスト（src/auth/application/auth.test.ts）で時計と番号を差し替えて確かめ、
// ここでは「そういうトークンが届いたら、外から何が見えるか」を、テストの側で同じ鍵で署名したトークンで確かめる。
// 端末の側（ログインの画面に戻して知らせる・つなぎ直す・空の入力を断る）は、frontend の単体テスト
// （frontend/src/features/auth/Login.test.tsx・frontend/src/shared/api/sessionEnd.test.ts）で確かめる。
// AUTH-013 は、初期データを入れるコマンド（backend/prisma/seed.ts）を、テストの DB につないで実際に動かす。
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { Role } from '@prisma/client';
import { ApiClient, Screen, eventually, givenVehicle, setupScenario, testDb, TEST_PASSWORD } from '../../support';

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

// ---- AUTH-002〜005・010〜012 ----

/** Background: 利用者「tanaka」（役割はオペレーター、パスワード「tanaka-pass1」） */
const TANAKA_PASSWORD = 'tanaka-pass1';
const HOUR_S = 60 * 60;
const NOTICE = {
  EXPIRED: 'ログインの有効期限が切れました。もう一度ログインしてください',
  REPLACED: '別の端末でログインされたため、この端末はログアウトしました',
  RESTARTED: '運行管理システムが再起動したため、ログアウトしました。もう一度ログインしてください',
};
const FORBIDDEN = 'この操作を行う権限がありません';

function givenTanaka() {
  return testDb().user.create({
    data: { username: 'tanaka', email: 'tanaka@example.test', passwordHash: bcrypt.hashSync(TANAKA_PASSWORD, 4), role: Role.OPERATOR },
  });
}

const login = (username: unknown, password: unknown) =>
  world.api.anonymous().post<{ success: boolean; token?: string; message?: string }>('/login', { username, password });

/** 端末で「tanaka」としてログインする */
async function loginTanaka(): Promise<ApiClient> {
  const res = await login('tanaka', TANAKA_PASSWORD);
  expect(res.status).toBe(200);
  return new ApiClient(world.api.baseUrl, res.body.token);
}

/** 運行管理システムと同じ鍵で、テストの側でトークンを作る（期限を過ぎたログイン・再起動の前のログインの代わり） */
const signedToken = (userId: string, opts: { expSecondsFromNow: number; sid: string }) =>
  jwt.sign({ username: 'tanaka', role: 'OPERATOR', sid: opts.sid, exp: Math.floor(Date.now() / 1000) + opts.expSecondsFromNow }, process.env.JWT_SECRET!, {
    subject: userId,
  });

const rejections = () => world.devLog.records().filter((r) => r.event === 'LOGIN_REJECTED');

test.each([
  { label: 'ユーザー名（登録されていない）', username: 'sato', password: TANAKA_PASSWORD },
  { label: 'パスワード', username: 'tanaka', password: 'wrong-pass1' },
])('AUTH-002 ユーザー名違い・パスワード違いのどちらでも、同じ文で断り、ログインさせない（$label）', async ({ username, password }) => {
  await givenTanaka();

  const res = await login(username, password);

  expect({ status: res.status, body: res.body }).toEqual({ status: 401, body: { success: false, message: 'ユーザー名またはパスワードが違います' } });
});

test.each([
  { label: 'ユーザー名', username: '', password: TANAKA_PASSWORD },
  { label: 'ユーザー名（空白だけ）', username: '   ', password: TANAKA_PASSWORD },
  { label: 'パスワード', username: 'tanaka', password: '' },
])('AUTH-003 運行管理システムは、ユーザー名が空・空白だけ、またはパスワードが空なら、同じ文で断り、ログインさせない（$label）', async ({ username, password }) => {
  await givenTanaka();

  const res = await login(username, password);

  expect({ status: res.status, body: res.body }).toEqual({ status: 400, body: { success: false, message: 'ユーザー名とパスワードを入力してください' } });
});

test('AUTH-004 ログインの期限を過ぎたログインで操作したら、断り、期限が切れたと知らせ、開発者向けの記録に理由を残す', async () => {
  const tanaka = await givenTanaka();
  await loginTanaka(); // 運行管理システムは、この利用者のログインを覚えている。期限だけが過ぎている
  const expired = new ApiClient(world.api.baseUrl, signedToken(tanaka.id, { expSecondsFromNow: -60, sid: 'expired' }));

  const res = await expired.get('/tasks');

  // タスクの一覧は見られず、知らせの文を返す（端末はこれをログインの画面に出す）
  expect({ status: res.status, body: res.body }).toEqual({ status: 401, body: { error: NOTICE.EXPIRED, notice: NOTICE.EXPIRED } });
  expect(await Screen.refused(world.api.baseUrl, expired.token!)).toEqual({ message: 'unauthorized', data: { notice: NOTICE.EXPIRED } });
  await eventually(() =>
    expect(rejections()).toMatchObject([
      { level: 'info', userId: tanaka.id, detail: { reason: 'EXPIRED', via: 'http' } },
      { level: 'info', userId: tanaka.id, detail: { reason: 'EXPIRED', via: 'socket' } },
    ]),
  );
});

test('AUTH-005 ログイン中に役割をオペレーターから閲覧者に変えられたら、リアルタイムの接続を切り、次の操作から閲覧者として扱い、タスクを作るのを断る', async () => {
  const tanaka = await givenTanaka();
  const terminalA = await loginTanaka();
  const screenA = await world.openScreen(terminalA);
  const admin = await world.api.loginAs('ADMIN', 'admin');

  expect((await admin.patch(`/users/${tanaka.id}`, { role: 'VIEWER' })).status).toBe(200);

  await eventually(() => expect(screenA.connected).toBe(false));
  // つなぎ直すと、閲覧者としてつながる（端末が自動でつなぎ直すところは、frontend の sessionEnd.test.ts）
  const again = await world.openScreen(terminalA);
  expect(again.connected).toBe(true);
  const res = await terminalA.post('/tasks', { title: '部品運搬', targetLocation: 'Dock-B' });
  expect({ status: res.status, body: res.body }).toEqual({ status: 403, body: { error: FORBIDDEN } });
});

test('AUTH-010 同じ利用者が別の端末でログインしたら、前の端末を切って知らせ、前の端末の操作は、別の端末でログインされたと知らせて断る', async () => {
  const tanaka = await givenTanaka();
  const terminalA = await loginTanaka();
  const screenA = await world.openScreen(terminalA);

  const terminalB = await loginTanaka();

  // 端末Bはログインでき、使える
  expect((await terminalB.get('/tasks')).status).toBe(200);
  // 端末Aのリアルタイムの接続は、知らせのあとに切られる
  await screenA.waitForEvent('session:replaced');
  await eventually(() => expect(screenA.connected).toBe(false));
  // そのあと端末Aのログインで操作すると、理由を知らせて断る
  const res = await terminalA.get('/tasks');
  expect({ status: res.status, body: res.body }).toEqual({ status: 401, body: { error: NOTICE.REPLACED, notice: NOTICE.REPLACED } });
  expect(await Screen.refused(world.api.baseUrl, terminalA.token!)).toEqual({ message: 'unauthorized', data: { notice: NOTICE.REPLACED } });
  await eventually(() =>
    expect(rejections()).toMatchObject([
      { userId: tanaka.id, detail: { reason: 'REPLACED', via: 'http' } },
      { userId: tanaka.id, detail: { reason: 'REPLACED', via: 'socket' } },
    ]),
  );
});

test('AUTH-011 手動操縦中の利用者が別の端末からログインしようとしたら、断り、前の端末の手動操縦を続けさせる', async () => {
  await givenTanaka();
  await givenVehicle({ id: 'AGV-01' });
  const terminalA = await loginTanaka();
  const screenA = await world.openScreen(terminalA);
  expect(await screenA.emit('manual_drive_start', { vehicleId: 'AGV-01' })).toEqual({ ok: true });

  try {
    const res = await login('tanaka', TANAKA_PASSWORD);

    expect({ status: res.status, body: res.body }).toEqual({
      status: 409,
      body: { success: false, message: 'このアカウントは別の端末で手動操縦中のため、いまはログインできません。操縦を終えてからログインしてください' },
    });
    // 端末Aのログインは有効なままで、手動操縦は続く
    expect((await terminalA.get('/tasks')).status).toBe(200);
    expect(screenA.connected).toBe(true);
    expect(await screenA.emit('manual_drive', { vehicleId: 'AGV-01', linear: 0.1, angular: 0 })).toEqual({ ok: true });
  } finally {
    await screenA.emit('manual_drive_end', { vehicleId: 'AGV-01' });
  }
});

test('AUTH-012 運行管理システムを再起動する前のログインで操作したら、ログインしてから 1 時間でも断り、再起動したと知らせる', async () => {
  // このテストの backend では、まだ一度も「tanaka」がログインしていない。再起動のあとと同じく、ログインの番号を覚えていない
  const tanaka = await givenTanaka();
  const beforeRestart = signedToken(tanaka.id, { expSecondsFromNow: 11 * HOUR_S, sid: 'before-restart' });

  const res = await new ApiClient(world.api.baseUrl, beforeRestart).get('/tasks');

  expect({ status: res.status, body: res.body }).toEqual({ status: 401, body: { error: NOTICE.RESTARTED, notice: NOTICE.RESTARTED } });
  expect(await Screen.refused(world.api.baseUrl, beforeRestart)).toEqual({ message: 'unauthorized', data: { notice: NOTICE.RESTARTED } });
  await eventually(() =>
    expect(rejections().map((r) => r.detail)).toEqual([
      { reason: 'RESTARTED', via: 'http' },
      { reason: 'RESTARTED', via: 'socket' },
    ]),
  );
});

// ---- AUTH-013 ----

const BACKEND_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

/**
 * 初期データを入れるコマンド（npm run db:seed が動かす prisma/seed.ts）を、テストの DB につないで動かす。
 * パスワードを指定しないときは空にする（手元の backend/.env の SEED_ADMIN_PASSWORD が混ざらないように。空は「指定していない」と同じ）
 */
function runSeedCommand(env: { NODE_ENV: string; SEED_ADMIN_PASSWORD?: string }): Promise<{ code: number | null; output: string }> {
  const tsxCli = createRequire(import.meta.url).resolve('tsx/cli');
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [tsxCli, 'prisma/seed.ts'], {
      cwd: BACKEND_DIR,
      env: { ...process.env, DATABASE_URL: process.env.DATABASE_URL, NODE_ENV: env.NODE_ENV, SEED_ADMIN_PASSWORD: env.SEED_ADMIN_PASSWORD ?? '' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let output = '';
    child.stdout.on('data', (d: Buffer) => (output += d.toString()));
    child.stderr.on('data', (d: Buffer) => (output += d.toString()));
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, output }));
  });
}

test.each([
  { env: '開発', nodeEnv: 'development', label: '「start-pass9」と指定してある', given: 'start-pass9', password: 'start-pass9' },
  { env: '開発', nodeEnv: 'development', label: '指定していない', given: undefined, password: 'admin123' },
  { env: '本番', nodeEnv: 'production', label: '「start-pass9」と指定してある', given: 'start-pass9', password: 'start-pass9' },
  { env: '本番', nodeEnv: 'production', label: '指定していない', given: undefined, password: undefined },
])(
  'AUTH-013 初期データを入れると管理者「admin」を作り、パスワードを指定していなければ、開発では「admin123」にし、本番では止める（$env・$label）',
  async ({ nodeEnv, given, password }) => {
    expect(await testDb().user.findUnique({ where: { email: 'admin@example.com' } })).toBeNull();

    const result = await runSeedCommand({ NODE_ENV: nodeEnv, SEED_ADMIN_PASSWORD: given });

    if (password === undefined) {
      // 初期データは入らずに止まり、決めた文だけを出す
      expect(result.code).toBe(1);
      expect(result.output.trim()).toBe('初期の管理者のパスワードを SEED_ADMIN_PASSWORD で指定してください。');
      expect(await testDb().user.count()).toBe(0);
      expect(await testDb().vehicle.count()).toBe(0);
      expect(await testDb().task.count()).toBe(0);
      return;
    }
    expect(result.code).toBe(0);
    expect(await testDb().user.findMany({ select: { username: true, role: true, email: true } })).toEqual([
      { username: 'admin', role: 'ADMIN', email: 'admin@example.com' },
    ]);
    const res = await login('admin', password);
    expect(res.status).toBe(200);
  },
  60000,
);
