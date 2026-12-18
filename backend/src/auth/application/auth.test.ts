// 認証の application の単体テスト（ポートを偽物にして、主な分かれ道だけ）
import { describe, expect, test } from 'vitest';
import type { AuthNotifier, AuthUser, Passwords, Tokens, Users } from './ports';
import { makeAuthenticate, makeCheckPassword, makeLogin } from './login';
import { makeManageUsers } from './manageUsers';

const alice: AuthUser & { passwordHash: string } = { id: 'u1', username: 'alice', role: 'ADMIN', passwordHash: 'hash:secret' };

function setup(opts: { driving?: boolean; admins?: string[] } = {}) {
  const calls: string[] = [];
  const users = {
    findCredentialsByUsername: async (name: string) => (name === 'alice' ? alice : null),
    findCredentialsById: async (id: string) => (id === alice.id ? alice : null),
    findAuthUser: async (id: string) => (id === alice.id ? { id, username: alice.username, role: alice.role } : null),
    findRole: async (id: string) => (id === alice.id ? alice.role : null),
    adminIds: async () => opts.admins ?? [alice.id],
    withAdminsLocked: (work: (u: Users) => Promise<unknown>) => work(users),
  } as unknown as Users;
  const passwords: Passwords = { hash: async (p) => `hash:${p}`, matches: async (p, h) => h === `hash:${p}` };
  const tokens: Tokens = {
    issue: (c) => `token:${c.userId}:${c.sid}`,
    read: (t) => (t.startsWith('token:') ? { userId: t.split(':')[1], username: 'alice', role: 'ADMIN', sid: t.split(':')[2] } : null),
  };
  const current = new Map<string, string>();
  const sessions = {
    start: (id: string) => {
      current.set(id, 's2');
      return 's2';
    },
    isCurrent: (id: string, sid: string | undefined) => !current.has(id) || current.get(id) === sid,
  };
  const notifier: AuthNotifier = {
    usersChanged: () => calls.push('usersChanged'),
    replaceSession: (id) => calls.push(`replace:${id}`),
    disconnectUser: (id) => calls.push(`disconnect:${id}`),
  };
  const login = makeLogin({ users, passwords, tokens, sessions, notifier, isUserDriving: () => !!opts.driving, loginHours: async () => 12 });
  const authenticate = makeAuthenticate({ users, tokens, sessions });
  return { login, authenticate, checkPassword: makeCheckPassword({ users, passwords }), manage: makeManageUsers({ users, passwords, notifier }), calls };
}

describe('設定の変更のサイン（本人のパスワード）', () => {
  test('本人のパスワードと合うときだけ true。利用者がいないときも false', async () => {
    const { checkPassword } = setup();
    expect(await checkPassword(alice.id, 'secret')).toBe(true);
    expect(await checkPassword(alice.id, 'bad')).toBe(false);
    expect(await checkPassword('nobody', 'secret')).toBe(false);
  });
});

describe('ログイン', () => {
  test('入力が無い・違う・手動操縦中は断る', async () => {
    expect(await setup().login({ username: ' ', password: 'x' })).toEqual({ kind: 'refused', reason: 'INPUT_REQUIRED' });
    expect(await setup().login({ username: 'alice', password: 'bad' })).toEqual({ kind: 'refused', reason: 'BAD_CREDENTIALS' });
    expect(await setup().login({ username: 'bob', password: 'secret' })).toEqual({ kind: 'refused', reason: 'BAD_CREDENTIALS' });
    expect(await setup({ driving: true }).login({ username: 'alice', password: 'secret' })).toEqual({ kind: 'refused', reason: 'DRIVING_ELSEWHERE' });
  });

  test('ログインすると前の端末を切り、前のトークンは使えなくなる', async () => {
    const { login, authenticate, calls } = setup();
    const result = await login({ username: ' alice ', password: 'secret' });
    expect(result).toEqual({ kind: 'done', token: 'token:u1:s2', user: { id: 'u1', username: 'alice', role: 'ADMIN' } });
    expect(calls).toEqual(['replace:u1']);
    expect(await authenticate('token:u1:s2')).toEqual({ id: 'u1', username: 'alice', role: 'ADMIN' });
    expect(await authenticate('token:u1:s1')).toBeNull();
    expect(await authenticate('garbage')).toBeNull();
  });
});

describe('利用者の管理', () => {
  test('最後の管理者は削除も権限の変更もできない。自分は削除できない', async () => {
    const { manage } = setup();
    expect(await manage.remove('u1', 'u1')).toEqual({ kind: 'refused', reason: 'DELETE_SELF' });
    expect(await manage.remove('x', 'u1')).toEqual({ kind: 'refused', reason: 'LAST_ADMIN_DELETE' });
    expect(await manage.update('x', 'u1', { role: 'OPERATOR' })).toEqual({ kind: 'refused', reason: 'LAST_ADMIN_ROLE' });
    expect(await manage.update('u1', 'u1', { role: 'OPERATOR' })).toEqual({ kind: 'refused', reason: 'OWN_ROLE' });
    expect(await manage.remove('x', 'nobody')).toEqual({ kind: 'refused', reason: 'USER_NOT_FOUND' });
  });
});
