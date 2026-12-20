// spec/auth/users.feature の、利用者の追加と、自分への操作のシナリオのテスト。外の窓口（HTTP の API・DB）だけを通す（docs/architecture.md の 16.1）
//
// Background の「管理者「admin」（メールアドレス「admin@example.com」）」は、各テストの最初に givenAdmin で DB に作る。
// AUTH-030・040 の、ログアウトさせた端末のログインの画面に理由を出すところは、frontend の単体テスト
// （frontend/src/shared/api/sessionEnd.test.ts・frontend/src/features/auth/Login.test.tsx）で確かめる。
// 書いていないもの：users.feature の 024・027〜029・032・041（このファイルの範囲の外）と 031（@未確認）。
// （ID は「AUTH-」を付けずに書く。付けると scripts/spec-check.mjs が、テストがあるものとして数えるため）
import bcrypt from 'bcryptjs';
import { expect, test } from 'vitest';
import { ApiClient, eventually, Screen, setupScenario, testDb, TEST_PASSWORD, type RoleName } from '../../support';

const world = setupScenario();

/** AUTH-020 で追加する利用者 */
const SUZUKI = { username: 'suzuki', email: 'suzuki@example.com', role: 'OPERATOR', password: 'password1' };

/** Background：管理者「admin」（メールアドレス「admin@example.com」）を登録し、ログインする */
async function givenAdmin() {
  await testDb().user.create({ data: { username: 'admin', email: 'admin@example.com', passwordHash: bcrypt.hashSync(TEST_PASSWORD, 4), role: 'ADMIN' } });
  return world.api.loginAs('ADMIN', 'admin');
}

/** 利用者の全部（増えも減りも変わりもしないことを確かめるため、更新日時まで含める） */
const allUsers = () => testDb().user.findMany({ orderBy: { username: 'asc' } });

const login = (username: string, password: string) =>
  world.api.anonymous().post<{ token?: string; user?: { username: string; role: RoleName }; message?: string }>('/login', { username, password });

test('AUTH-020 管理者が利用者を追加したら、運行管理システムは保存し、その人をログインできるようにする', async () => {
  const admin = await givenAdmin();
  expect(await testDb().user.findUnique({ where: { username: 'suzuki' } })).toBeNull();

  const before = Date.now();
  const res = await admin.post('/users', SUZUKI);
  const after = Date.now();

  expect(res.status).toBe(201);
  const saved = await testDb().user.findUniqueOrThrow({ where: { username: 'suzuki' } });
  expect(saved).toMatchObject({ username: 'suzuki', email: 'suzuki@example.com', role: 'OPERATOR' });
  // 登録日時に今の時刻が入る（DB の時計と 1 秒までずれてよい）
  expect(saved.createdAt.getTime()).toBeGreaterThanOrEqual(before - 1000);
  expect(saved.createdAt.getTime()).toBeLessThanOrEqual(after + 1000);

  // 保存された内容にも応答にも、パスワードそのものは入っていない
  expect(JSON.stringify(saved)).not.toContain('password1');
  expect(JSON.stringify(res.body)).not.toContain('password1');
  expect(res.body).not.toHaveProperty('password');
  expect(res.body).not.toHaveProperty('passwordHash');

  // 「suzuki」は「password1」でログインでき、オペレーターとして扱われる
  const loggedIn = await login('suzuki', 'password1');
  expect(loggedIn.status).toBe(200);
  expect(loggedIn.body.user).toMatchObject({ username: 'suzuki', role: 'OPERATOR' });
  const suzuki = new ApiClient(world.api.baseUrl, loggedIn.body.token);
  expect((await suzuki.get('/me')).body).toMatchObject({ user: { username: 'suzuki', role: 'OPERATOR' } });
  // 利用者の管理（管理者だけ）は断られる
  expect((await suzuki.get('/users')).status).toBe(403);
});

test.each([
  { role: 'OPERATOR', action: '利用者の一覧を見よう' },
  { role: 'OPERATOR', action: '利用者「suzuki2」を追加' },
  { role: 'VIEWER', action: '利用者の一覧を見よう' },
  { role: 'VIEWER', action: '「admin」を削除' },
] as const)('AUTH-021 オペレーター・閲覧者が利用者を見る・追加する・削除しようとしたら、断り、利用者は何も変わらない（$role が $action とする）', async ({ role, action }) => {
  await givenAdmin();
  const sato = await world.api.loginAs(role, 'sato');
  const adminId = (await testDb().user.findUniqueOrThrow({ where: { username: 'admin' } })).id;
  const before = await allUsers();

  const res =
    action === '利用者の一覧を見よう'
      ? await sato.get('/users')
      : action === '利用者「suzuki2」を追加'
        ? await sato.post('/users', { ...SUZUKI, username: 'suzuki2', email: 'suzuki2@example.com' })
        : await sato.delete(`/users/${adminId}`);

  expect({ status: res.status, body: res.body }).toEqual({ status: 403, body: { error: 'この操作を行う権限がありません' } });
  expect(await allUsers()).toEqual(before);
});

const USERNAME_RULE = 'ユーザー名は空白なしの 1〜32 文字にしてください';
const EMAIL_RULE = 'メールアドレスの形が正しくありません';
const PASSWORD_RULE = 'パスワードは 8〜72 文字にしてください';

test.each([
  { field: 'username', label: 'ユーザー名が空', value: '', error: USERNAME_RULE },
  { field: 'username', label: 'ユーザー名が空白を含む「suzu ki」', value: 'suzu ki', error: USERNAME_RULE },
  { field: 'username', label: 'ユーザー名が33文字', value: 's'.repeat(33), error: USERNAME_RULE },
  { field: 'email', label: 'メールアドレスが「@」の無い「suzuki」', value: 'suzuki', error: EMAIL_RULE },
  { field: 'email', label: 'メールアドレスが255文字', value: `${'s'.repeat(255 - '@example.com'.length)}@example.com`, error: EMAIL_RULE },
  { field: 'password', label: 'パスワードが7文字', value: 'p'.repeat(7), error: PASSWORD_RULE },
  { field: 'password', label: 'パスワードが73文字', value: 'p'.repeat(73), error: PASSWORD_RULE },
])('AUTH-022 入力が決まりに合わなければ、追加を断り、利用者は増えない（$label）', async ({ field, value, error }) => {
  const admin = await givenAdmin();
  const before = await allUsers();

  const res = await admin.post('/users', { ...SUZUKI, [field]: value });

  expect({ status: res.status, body: res.body }).toEqual({ status: 400, body: { error } });
  expect(await allUsers()).toEqual(before);
});

test.each([
  { label: 'ユーザー名', input: { username: 'suzuki', email: 'suzuki2@example.com' }, error: 'そのユーザー名はすでに使われています' },
  { label: 'メールアドレス', input: { username: 'suzuki2', email: 'suzuki@example.com' }, error: 'そのメールアドレスはすでに使われています' },
])('AUTH-023 $label がほかの利用者と同じなら、追加を断り、利用者は増えない', async ({ input, error }) => {
  await testDb().user.create({ data: { username: 'suzuki', email: 'suzuki@example.com', passwordHash: bcrypt.hashSync('password1', 4), role: 'OPERATOR' } });
  const admin = await givenAdmin();
  const before = await allUsers();

  const res = await admin.post('/users', { ...SUZUKI, ...input });

  expect({ status: res.status, body: res.body }).toEqual({ status: 409, body: { error } });
  expect(await allUsers()).toEqual(before);
});

test('AUTH-025 管理者が自分自身を削除しようとしたら、断り、何も変わらない', async () => {
  const admin = await givenAdmin();
  const before = await allUsers();

  const res = await admin.delete(`/users/${admin.user!.id}`);

  expect({ status: res.status, body: res.body }).toEqual({ status: 409, body: { error: '自分自身は削除できません' } });
  // 「admin」は残る（ほかの利用者も変わらない）
  expect(await allUsers()).toEqual(before);
  expect(await testDb().user.findUnique({ where: { username: 'admin' } })).not.toBeNull();
});

test('AUTH-026 管理者が自分の役割を変えようとしたら、断り、管理者のままにする', async () => {
  const admin = await givenAdmin();

  const res = await admin.patch(`/users/${admin.user!.id}`, { role: 'OPERATOR' });

  expect({ status: res.status, body: res.body }).toEqual({
    status: 409,
    body: { error: '自分の権限は変更できません（ほかの管理者に変更してもらってください）' },
  });
  expect((await testDb().user.findUniqueOrThrow({ where: { username: 'admin' } })).role).toBe('ADMIN');
});

// ---- AUTH-030・040：パスワードが変わったら、前のログインを使えなくする ----

const BAD_CREDENTIALS = { status: 401, body: { success: false, message: 'ユーザー名またはパスワードが違います' } };
const PASSWORD_CHANGED = 'パスワードが変わったため、この端末はログアウトしました。新しいパスワードでログインしてください';

/** 利用者を、そのパスワードで DB に作る */
const givenUser = (username: string, role: RoleName, password: string) =>
  testDb().user.create({ data: { username, email: `${username}@example.com`, role, passwordHash: bcrypt.hashSync(password, 4) } });

/** 端末でログインする */
async function loginOn(username: string, password: string): Promise<ApiClient> {
  const res = await login(username, password);
  expect(res.status).toBe(200);
  return new ApiClient(world.api.baseUrl, res.body.token);
}

/** そのログインで操作すると、パスワードが変わったと知らせて断られる（API と、画面の接続の両方） */
async function expectLoggedOutByPasswordChange(terminal: ApiClient) {
  const res = await terminal.get('/tasks');
  expect({ status: res.status, body: res.body }).toEqual({ status: 401, body: { error: PASSWORD_CHANGED, notice: PASSWORD_CHANGED } });
  expect(await Screen.refused(world.api.baseUrl, terminal.token!)).toEqual({ message: 'unauthorized', data: { notice: PASSWORD_CHANGED } });
}

test('AUTH-030 今のパスワードが合っていれば新しいパスワードに変え、前のパスワードでのログインを断り、変えた端末のほかのログインは使えなくする', async () => {
  await givenAdmin();
  await givenUser('tanaka', 'OPERATOR', 'tanaka-pass1');
  const terminalB = await loginOn('tanaka', 'tanaka-pass1'); // 前に端末Bでログインしたときのログイン（期限内）
  const terminalA = await loginOn('tanaka', 'tanaka-pass1');
  const screenA = await world.openScreen(terminalA);

  const res = await terminalA.put('/me/password', { currentPassword: 'tanaka-pass1', newPassword: 'newpass12' });

  expect({ status: res.status, body: res.body }).toEqual({ status: 200, body: { ok: true } });
  // 端末Aのログインは続き、端末Aで操作できる（画面の接続も切れない）
  expect((await terminalA.get('/tasks')).status).toBe(200);
  expect(screenA.connected).toBe(true);
  expect(screenA.eventsNamed('session:ended')).toEqual([]);
  // 端末Bの前のログインで操作すると断られる
  await expectLoggedOutByPasswordChange(terminalB);
  // 次から「newpass12」でログインでき、「tanaka-pass1」では断られる
  const wrong = await login('tanaka', 'tanaka-pass1');
  expect({ status: wrong.status, body: wrong.body }).toEqual(BAD_CREDENTIALS);
  expect((await login('tanaka', 'newpass12')).status).toBe(200);
});

test('AUTH-030 管理者が利用者の管理で自分のパスワードを設定し直したときも、今の端末のログインは続け、ほかのログインは使えなくする（2026-12-20 に決めた）', async () => {
  await givenAdmin(); // パスワードは TEST_PASSWORD
  const terminalB = await loginOn('admin', TEST_PASSWORD); // 前に端末Bでログインしたときのログイン（期限内）
  const terminalA = await loginOn('admin', TEST_PASSWORD);
  const screenA = await world.openScreen(terminalA);
  const me = (await terminalA.get<{ user: { id: string } }>('/me')).body.user;

  const res = await terminalA.patch(`/users/${me.id}`, { password: 'adminpass9' });

  expect(res.status).toBe(200);
  // 端末Aのログインは続き、画面の接続も切れない
  expect((await terminalA.get('/tasks')).status).toBe(200);
  expect(screenA.connected).toBe(true);
  expect(screenA.eventsNamed('session:ended')).toEqual([]);
  // 端末Bの前のログインで操作すると断られる
  await expectLoggedOutByPasswordChange(terminalB);
  expect((await login('admin', 'adminpass9')).status).toBe(200);
});

test('AUTH-040 管理者が利用者のパスワードを設定し直したら、次から新しいパスワードでだけログインさせ、その人のログイン中の端末はすぐログアウトさせる', async () => {
  const admin = await givenAdmin();
  const suzuki = await givenUser('suzuki', 'OPERATOR', 'password1');
  const terminalB = await loginOn('suzuki', 'password1');
  const screenB = await world.openScreen(terminalB);
  const adminScreen = await world.openScreen(admin);

  const res = await admin.patch(`/users/${suzuki.id}`, { password: 'resetpass9' });

  expect(res.status).toBe(200);
  // 端末Bの、運行管理システムとのリアルタイムの接続が、理由の知らせのあとに切られ、端末Bはログアウトする
  expect(await screenB.waitForEvent('session:ended')).toEqual({ notice: PASSWORD_CHANGED });
  await eventually(() => expect(screenB.connected).toBe(false));
  // そのあと端末Bの前のログインで操作すると断られる
  await expectLoggedOutByPasswordChange(terminalB);
  // 利用者の一覧が変わったことが、ログインしている端末に知らされる
  await adminScreen.waitForEvent('users:changed');
  // 「suzuki」は「resetpass9」でログインでき、「password1」では断られる
  const wrong = await login('suzuki', 'password1');
  expect({ status: wrong.status, body: wrong.body }).toEqual(BAD_CREDENTIALS);
  expect((await login('suzuki', 'resetpass9')).status).toBe(200);
});
