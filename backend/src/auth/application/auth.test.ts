// 認証の application の単体テスト（ポートを偽物にして、主な分かれ道だけ）
import { describe, expect, test } from 'vitest';
import type { AuthNotifier, AuthUser, Passwords, SessionState, Tokens, Users } from './ports';
import { makeAuthenticate, makeCheckPassword, makeLogin } from './login';
import { makeManageUsers } from './manageUsers';

const alice: AuthUser & { passwordHash: string } = { id: 'u1', username: 'alice', role: 'ADMIN', passwordHash: 'hash:secret' };

/** 時刻を進められる時計 */
function fakeClock(start: string) {
  let now = new Date(start);
  return { now: () => now, set: (t: string) => (now = new Date(t)) };
}

/** ログインの番号（運行管理システムのメモリ）。restart で忘れる */
function fakeSessions() {
  let current = new Map<string, string>();
  let n = 0;
  return {
    start: (id: string) => {
      const sid = `s${++n}`;
      current.set(id, sid);
      return sid;
    },
    check: (id: string, sid: string | undefined): SessionState => (!current.has(id) ? 'unknown' : current.get(id) === sid ? 'current' : 'replaced'),
    restart: () => (current = new Map()),
  };
}

function setup(opts: { driving?: boolean; admins?: string[]; loginHours?: number } = {}) {
  const calls: string[] = [];
  const users = {
    findCredentialsByUsername: async (name: string) => (name === 'alice' ? alice : null),
    findCredentialsById: async (id: string) => (id === alice.id ? alice : null),
    findAuthUser: async (id: string) => (id === alice.id ? { id, username: alice.username, role: alice.role } : null),
    findRole: async (id: string) => (id === alice.id ? alice.role : null),
    adminIds: async () => opts.admins ?? [alice.id],
  } as unknown as Users;
  const passwords: Passwords = { hash: async (p) => `hash:${p}`, matches: async (p, h) => h === `hash:${p}` };
  // トークンは「token:利用者:番号:期限（ミリ秒）」
  const tokens: Tokens = {
    issue: (c) => `token:${c.userId}:${c.sid}:${c.expiresAt.getTime()}`,
    read: (t) => {
      const [head, userId, sid, exp] = t.split(':');
      return head === 'token' ? { userId, username: 'alice', role: 'ADMIN', sid, expiresAt: new Date(Number(exp)) } : null;
    },
  };
  const sessions = fakeSessions();
  const clock = fakeClock('2026-12-09T09:00:00+09:00');
  const notifier: AuthNotifier = {
    usersChanged: () => calls.push('usersChanged'),
    replaceSession: (id) => calls.push(`replace:${id}`),
    disconnectUser: (id) => calls.push(`disconnect:${id}`),
  };
  let hours = opts.loginHours ?? 12;
  const login = makeLogin({ users, passwords, tokens, sessions, notifier, isUserDriving: () => !!opts.driving, loginHours: async () => hours, clock });
  const authenticate = makeAuthenticate({ users, tokens, sessions, clock });
  const loginAlice = async () => {
    const r = await login({ username: 'alice', password: 'secret' });
    if (r.kind !== 'done') throw new Error('ログインできなかった');
    return r.token;
  };
  return {
    login,
    loginAlice,
    authenticate,
    clock,
    sessions,
    setLoginHours: (h: number) => (hours = h),
    checkPassword: makeCheckPassword({ users, passwords }),
    manage: makeManageUsers({ users, passwords, notifier }),
    calls,
  };
}

const ok = { kind: 'ok', user: { id: 'u1', username: 'alice', role: 'ADMIN' } };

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

  test('AUTH-010 ログインすると前の端末を切り、前の端末のトークンは「別の端末でログインされた」として断る', async () => {
    const { loginAlice, authenticate, calls } = setup();
    const first = await loginAlice();
    const second = await loginAlice();
    expect(calls).toEqual(['replace:u1', 'replace:u1']);
    expect(await authenticate(second)).toEqual(ok);
    expect(await authenticate(first)).toEqual({ kind: 'rejected', reason: 'REPLACED', userId: 'u1' });
    expect(await authenticate('garbage')).toEqual({ kind: 'rejected', reason: 'INVALID_TOKEN' });
  });
});

describe('ログインが有効な時間', () => {
  test('AUTH-001 ログインは、ログインした時刻から、設定「ログインが有効な時間」（既定 12 時間）のあいだ有効', async () => {
    const { loginAlice, authenticate, clock } = setup();
    const token = await loginAlice(); // 09:00
    clock.set('2026-12-09T20:59:59+09:00');
    expect(await authenticate(token)).toEqual(ok);
    clock.set('2026-12-09T21:00:00+09:00');
    expect(await authenticate(token)).toEqual({ kind: 'rejected', reason: 'EXPIRED', userId: 'u1' });
  });

  test('AUTH-004 09:00 にログインし、21:01 に操作したら、期限切れとして断る', async () => {
    const { loginAlice, authenticate, clock } = setup({ loginHours: 12 });
    const token = await loginAlice();
    clock.set('2026-12-09T21:01:00+09:00');
    expect(await authenticate(token)).toEqual({ kind: 'rejected', reason: 'EXPIRED', userId: 'u1' });
  });

  test('SETTINGS-104 有効な時間を変えても、ログインしている端末はそのまま。次のログインから効く', async () => {
    const { loginAlice, authenticate, clock, setLoginHours } = setup({ loginHours: 12 });
    const before = await loginAlice(); // 09:00 に 12 時間で
    clock.set('2026-12-09T11:00:00+09:00');
    setLoginHours(1);
    expect(await authenticate(before)).toEqual(ok);
    const after = await loginAlice(); // 11:00 に 1 時間で
    clock.set('2026-12-09T12:00:00+09:00');
    expect(await authenticate(after)).toEqual({ kind: 'rejected', reason: 'EXPIRED', userId: 'u1' });
  });
});

describe('運行管理システムの再起動', () => {
  test('AUTH-012 再起動したら、ログインしてから 1 時間しかたっていなくても、再起動の前のログインは断る', async () => {
    const { loginAlice, authenticate, clock, sessions } = setup();
    const token = await loginAlice();
    clock.set('2026-12-09T10:00:00+09:00');
    sessions.restart();
    expect(await authenticate(token)).toEqual({ kind: 'rejected', reason: 'RESTARTED', userId: 'u1' });
    // ログインし直せば使える
    expect(await authenticate(await loginAlice())).toEqual(ok);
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
