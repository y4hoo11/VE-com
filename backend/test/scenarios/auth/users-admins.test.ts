// spec/auth/users.feature のうち、管理者を残すこと・もういない利用者・利用者を作るコマンドのシナリオのテスト。
// 外の窓口（HTTP の API・DB・利用者を作るコマンド）だけを通す（docs/architecture.md の 16.1）
//
// AUTH-029 の「ほぼ同時」は、テストが管理者の行をロックして2つの削除をそこで待たせ、ロックを放して起こす（test/support/locks.ts）。
// backend は、管理者を減らす操作の前に、管理者の行を SELECT … FOR UPDATE でロックする（src/auth/outbound/prismaUsers.ts の withAdminsLocked）。
// AUTH-024 は、利用者を作るコマンド（backend/prisma/createUser.ts）を、テストの DB につないで実際に動かす。
// 書いていないもの：users.feature のほかのシナリオ（このファイルの受け持ちではない。別のファイルで書く）
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import bcrypt from 'bcryptjs';
import type { Role } from '@prisma/client';
import { expect, test } from 'vitest';
import { holdLock, setupScenario, testDb, TEST_PASSWORD, waitForLockWaiters, type ApiClient } from '../../support';

const world = setupScenario();

const BACKEND_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const LAST_ADMIN_DELETE = '管理者が1人もいなくなるため、削除できません';

/** 利用者を DB に作る（パスワードは TEST_PASSWORD。loginAs でそのままログインできる） */
async function givenUser(username: string, role: Role, email = `${username}@example.com`) {
  return testDb().user.create({ data: { username, email, role, passwordHash: bcrypt.hashSync(TEST_PASSWORD, 4) } });
}

/** Background：管理者「admin」（メールアドレス「admin@example.com」）が登録されている */
const givenAdmin = () => givenUser('admin', 'ADMIN', 'admin@example.com');

const userNames = async () => (await testDb().user.findMany({ select: { username: true }, orderBy: { username: 'asc' } })).map((u) => u.username);

test.each([
  { operation: '削除', run: (admin: ApiClient, id: string) => admin.delete(`/users/${id}`) },
  { operation: '閲覧者に変更', run: (admin: ApiClient, id: string) => admin.patch(`/users/${id}`, { role: 'VIEWER' }) },
])('AUTH-041 もういない利用者を削除・閲覧者に変更しようとしたら、断り、利用者は何も変わらない（$operation）', async ({ run }) => {
  await givenAdmin();
  const admin = await world.api.loginAs('ADMIN', 'admin');
  // 利用者「suzuki」は、ほかの管理者がもう削除した
  const suzuki = await givenUser('suzuki', 'OPERATOR');
  await givenUser('admin2', 'ADMIN');
  const admin2 = await world.api.loginAs('ADMIN', 'admin2');
  expect((await admin2.delete(`/users/${suzuki.id}`)).status).toBe(200);
  const before = await userNames();

  const res = await run(admin, suzuki.id);

  expect({ status: res.status, body: res.body }).toEqual({ status: 404, body: { error: 'ユーザーが見つかりません' } });
  expect(await userNames()).toEqual(before);
});

test('AUTH-029 管理者2人がほぼ同時に互いを削除しようとしても、片方だけを削除し、もう片方は断り、管理者を少なくとも1人残す', async () => {
  // 管理者は「admin」と「admin2」の2人だけで、2人ともログインしている
  await givenAdmin();
  await givenUser('admin2', 'ADMIN');
  const admin = await world.api.loginAs('ADMIN', 'admin');
  const admin2 = await world.api.loginAs('ADMIN', 'admin2');

  // 2つの削除を、管理者の行のロックで待たせてから、同時に放す
  const lock = await holdLock((tx) => tx.$queryRaw`SELECT id FROM users WHERE role = 'ADMIN' FOR UPDATE`);
  const deleting = [admin.delete(`/users/${admin2.user!.id}`), admin2.delete(`/users/${admin.user!.id}`)];
  await waitForLockWaiters(/FROM users WHERE role = 'ADMIN'/, 2);
  await lock.commit();
  const [byAdmin, byAdmin2] = await Promise.all(deleting);

  // どちらか1人だけが削除され、もう一方の削除は断られる
  const results = [byAdmin, byAdmin2].map((r) => ({ status: r.status, body: r.body }));
  expect(results).toEqual(expect.arrayContaining([{ status: 200, body: { ok: true } }, { status: 409, body: { error: LAST_ADMIN_DELETE } }]));
  // 管理者は1人残る（削除できた側が残り、削除された側はいなくなる）
  const admins = await testDb().user.findMany({ where: { role: 'ADMIN' }, select: { username: true } });
  expect(admins).toEqual([{ username: byAdmin.status === 200 ? 'admin' : 'admin2' }]);
});

/** 利用者を作るコマンドを、テストの DB につないで動かす。password を聞かれたら答える */
function runCreateUserCommand(args: string[], password?: string): Promise<{ code: number | null; stdout: string; stderr: string }> {
  const tsxCli = createRequire(import.meta.url).resolve('tsx/cli');
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [tsxCli, 'prisma/createUser.ts', ...args], {
      cwd: BACKEND_DIR,
      env: { ...process.env, DATABASE_URL: process.env.DATABASE_URL },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d: Buffer) => (stdout += d.toString()));
    child.stderr.on('data', (d: Buffer) => (stderr += d.toString()));
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, stdout, stderr }));
    child.stdin.end(password === undefined ? '' : `${password}\n`);
  });
}

test.each([
  { item: 'ユーザー名', value: '空白を含む「suzu ki」', args: ['suzu ki'], password: undefined, message: 'ユーザー名は空白なしの 1〜32 文字にしてください' },
  { item: 'ユーザー名', value: '33文字', args: ['s'.repeat(33)], password: undefined, message: 'ユーザー名は空白なしの 1〜32 文字にしてください' },
  { item: 'パスワード', value: '7文字「pass123」', args: ['suzuki'], password: 'pass123', message: 'パスワードは 8〜72 文字にしてください' },
  { item: 'パスワード', value: '73文字', args: ['suzuki'], password: 'p'.repeat(73), message: 'パスワードは 8〜72 文字にしてください' },
])(
  'AUTH-024 利用者を作るコマンドでも、運行管理システムで追加するときと同じ決まりで、ユーザー名（空白入り・33文字）とパスワード（7文字・73文字）を断り、利用者は増えない（$item が $value）',
  async ({ args, password, message }) => {
    await givenAdmin();
    const before = await userNames();
    expect(before).not.toContain('suzuki');

    const result = await runCreateUserCommand(args, password);

    // コマンドは文を出して止まる
    expect(result.code).toBe(1);
    expect(result.stderr).toContain(message);
    expect(await userNames()).toEqual(before);
  },
  30000,
);
