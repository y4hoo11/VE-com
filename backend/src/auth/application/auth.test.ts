// 認証の application の単体テスト（ポートを偽物にして、主な分かれ道だけ）
import { describe, expect, test } from 'vitest';
import type { AuthNotifier, AuthUser, LoginSessions, Passwords, Tokens, Users } from './ports';
import { makeAuthenticate, makeCheckPassword, makeLogin } from './login';
import { makeManageUsers } from './manageUsers';

const alice: AuthUser & { passwordHash: string } = { id: 'u1', username: 'alice', role: 'ADMIN', passwordHash: 'hash:secret' };

const NOW = new Date('2026-12-03T09:00:00+09:00');
const HOUR_MS = 60 * 60 * 1000;

function setup(opts: { driving?: boolean; admins?: string[] } = {}) {
  const calls: string[] = [];
  const users = {
    findCredentialsByUsername: async (name: string) => (name === 'alice' ? alice : null),
    findCredentialsById: async (id: string) => (id === alice.id ? alice : null),
    findAuthUser: async (id: string) => (id === alice.id ? { id, username: alice.username, role: alice.role } : null),
    findRole: async (id: string) => (id === alice.id ? alice.role : null),
    adminIds: async () => opts.admins ?? [alice.id],
    withAdminsLocked: (work: (u: Users) => Promise<unknown>) => work(users),
    update: async (id: string) => ({ kind: 'done', user: { id, username: alice.username, email: 'alice@example.test', role: alice.role, createdAt: NOW } }),
    setPasswordHash: async () => undefined,
  } as unknown as Users;
  const passwords: Passwords = { hash: async (p) => `hash:${p}`, matches: async (p, h) => h === `hash:${p}` };
  // トークンは「token:利用者:番号:期限のミリ秒」
  const tokens: Tokens = {
    issue: (c) => `token:${c.userId}:${c.sid}:${c.expiresAt.getTime()}`,
    read: (t) => {
      const [kind, userId, sid, exp] = t.split(':');
      return kind === 'token' ? { userId, username: 'alice', role: 'ADMIN', sid, expiresAt: new Date(Number(exp)) } : null;
    },
  };
  const current = new Map<string, string>();
  const sessions: LoginSessions = {
    start: (id) => {
      current.set(id, 's2');
      return 's2';
    },
    check: (id, sid) => (!current.has(id) ? 'unknown' : current.get(id) === sid ? 'current' : 'replaced'),
    passwordChanged: (id, o) => calls.push(`passwordChanged:${id}:${o.keepCurrent ? 'keep' : 'all'}`),
  };
  const clock = { at: NOW, now: () => clock.at };
  const notifier: AuthNotifier = {
    usersChanged: () => calls.push('usersChanged'),
    replaceSession: (id) => calls.push(`replace:${id}`),
    disconnectUser: (id) => calls.push(`disconnect:${id}`),
    passwordChanged: (id) => calls.push(`logout:${id}`),
  };
  const login = makeLogin({ users, passwords, tokens, sessions, notifier, isUserDriving: () => !!opts.driving, loginHours: async () => 12, clock });
  const authenticate = makeAuthenticate({ users, tokens, sessions, clock });
  return { login, authenticate, clock, current, checkPassword: makeCheckPassword({ users, passwords }), manage: makeManageUsers({ users, passwords, notifier, sessions }), calls };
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
    const token = `token:u1:s2:${NOW.getTime() + 12 * HOUR_MS}`;
    expect(result).toEqual({ kind: 'done', token, user: { id: 'u1', username: 'alice', role: 'ADMIN' } });
    expect(calls).toEqual(['replace:u1']);
    expect(await authenticate(token)).toEqual({ kind: 'ok', user: { id: 'u1', username: 'alice', role: 'ADMIN' } });
    expect(await authenticate(`token:u1:s1:${NOW.getTime() + 12 * HOUR_MS}`)).toEqual({ kind: 'rejected', reason: 'REPLACED', userId: 'u1' });
    expect(await authenticate('garbage')).toEqual({ kind: 'rejected', reason: 'INVALID_TOKEN' });
  });

  test('AUTH-004 ログインから 12 時間たったら（09:00 に入り 21:01 に操作）、期限切れとして断る。21:00 より前なら通す', async () => {
    const { login, authenticate, clock } = setup();
    const result = await login({ username: 'alice', password: 'secret' });
    if (result.kind !== 'done') throw new Error('ログインできませんでした');

    clock.at = new Date('2026-12-03T20:59:59+09:00');
    expect(await authenticate(result.token)).toMatchObject({ kind: 'ok' });
    clock.at = new Date('2026-12-03T21:01:00+09:00');
    expect(await authenticate(result.token)).toEqual({ kind: 'rejected', reason: 'EXPIRED', userId: 'u1' });
  });

  test('AUTH-012 再起動の前のログイン（運行管理システムが覚えていない番号）は、期限の内でも断る', async () => {
    const { login, authenticate, clock, current } = setup();
    const result = await login({ username: 'alice', password: 'secret' });
    if (result.kind !== 'done') throw new Error('ログインできませんでした');

    current.clear(); // 再起動すると、ログインの番号を忘れる
    clock.at = new Date('2026-12-03T10:00:00+09:00');
    expect(await authenticate(result.token)).toEqual({ kind: 'rejected', reason: 'RESTARTED', userId: 'u1' });
  });

  test('削除された利用者のトークンは断る', async () => {
    const { authenticate, current } = setup();
    current.set('gone', 's2'); // ログインしたあとで削除された
    expect(await authenticate(`token:gone:s2:${NOW.getTime() + HOUR_MS}`)).toEqual({ kind: 'rejected', reason: 'USER_GONE', userId: 'gone' });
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

  test('AUTH-040 管理者がほかの利用者のパスワードを設定し直したら、その人のログインを全部使えなくし、端末をログアウトさせる（再接続はさせない）', async () => {
    const { manage, calls } = setup({ admins: ['x', 'u1'] });
    expect(await manage.update('x', 'u1', { password: 'resetpass9', role: 'OPERATOR' })).toMatchObject({ kind: 'done' });
    expect(calls).toEqual(['usersChanged', 'passwordChanged:u1:all', 'logout:u1']);
  });

  test('AUTH-030 管理者が利用者の管理で自分のパスワードを設定し直したら、自分で変えたときと同じく、今の端末のログインは続ける', async () => {
    const { manage, calls } = setup();
    expect(await manage.update('u1', 'u1', { password: 'resetpass9' })).toMatchObject({ kind: 'done' });
    expect(calls).toEqual(['usersChanged', 'passwordChanged:u1:keep']);
  });

  test('AUTH-030 自分のパスワードを変えたら、変えた端末のログインは続け、ほかのログインを使えなくする。断ったときは何もしない', async () => {
    const { manage, calls } = setup();
    expect(await manage.changeMyPassword('u1', { currentPassword: 'wrong-pass', newPassword: 'newpass12' })).toEqual({ kind: 'refused', reason: 'WRONG_CURRENT_PASSWORD' });
    expect(calls).toEqual([]);
    expect(await manage.changeMyPassword('u1', { currentPassword: 'secret', newPassword: 'newpass12' })).toEqual({ kind: 'done', value: null });
    expect(calls).toEqual(['passwordChanged:u1:keep']);
  });
});

describe('ログインが無効になった理由', () => {
  test('AUTH-030・040 パスワードが変わる前のログインは、パスワードが変わったとして断る', async () => {
    const users = { findAuthUser: async () => null } as unknown as Users;
    const tokens: Tokens = { issue: () => '', read: () => ({ userId: 'u1', username: 'alice', role: 'ADMIN', sid: 's1', expiresAt: new Date(NOW.getTime() + HOUR_MS) }) };
    const sessions: LoginSessions = { start: () => 's', check: () => 'passwordChanged', passwordChanged: () => undefined };
    const authenticate = makeAuthenticate({ users, tokens, sessions, clock: { now: () => NOW } });
    expect(await authenticate('t')).toEqual({ kind: 'rejected', reason: 'PASSWORD_CHANGED', userId: 'u1' });
  });
});
