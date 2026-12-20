// auth/application/login.ts
// ログインと、ログインの確認（HTTP と Socket.IO の両方で使う）。前は auth/authController.ts・auth/middleware/auth.ts。
//   - 同時にログインできるのは1端末だけ（後からログインした方が有効）。ただし前の端末が手動操縦中なら、新しいログインを断る（操縦を途中で切らないため）
//   - 存在しないユーザー名でも同じ時間をかけて照合する（応答時間の差から「そのユーザー名が存在するか」を推測させない）
//   - 「ユーザー名が違う」「パスワードが違う」を区別しない
import type { Clock } from '../../shared/application/clock';
import type { AuthNotifier, AuthUser, LoginSessions, Passwords, Tokens, Users } from './ports';

const HOUR_MS = 60 * 60 * 1000;

export type LoginResult =
  | { kind: 'refused'; reason: 'INPUT_REQUIRED' | 'BAD_CREDENTIALS' | 'DRIVING_ELSEWHERE' }
  | { kind: 'done'; token: string; user: AuthUser };

export function makeLogin(deps: {
  users: Users;
  passwords: Passwords;
  tokens: Tokens;
  sessions: LoginSessions;
  notifier: AuthNotifier;
  /** 手動操縦中か（遠隔操作のコンテキストが持つ。main/auth.ts から渡す） */
  isUserDriving: (userId: string) => boolean;
  /** 設定「ログインが有効な時間」[時間]（設定のコンテキストが持つ。main/auth.ts から渡す）。ログインのたびに読むので、変えた値は次のログインから効く（SETTINGS-104） */
  loginHours: () => Promise<number>;
  clock: Clock;
}) {
  const { users, passwords, tokens, sessions, notifier } = deps;
  return async (input: { username: unknown; password: unknown }): Promise<LoginResult> => {
    const { username, password } = input;
    if (typeof username !== 'string' || typeof password !== 'string' || !username.trim() || !password) return { kind: 'refused', reason: 'INPUT_REQUIRED' };

    const user = await users.findCredentialsByUsername(username.trim());
    const ok = await passwords.matches(password, user?.passwordHash ?? null);
    if (!user || !ok) return { kind: 'refused', reason: 'BAD_CREDENTIALS' };

    if (deps.isUserDriving(user.id)) return { kind: 'refused', reason: 'DRIVING_ELSEWHERE' };
    const sid = sessions.start(user.id); // これまでのログイン（前の端末のトークン）を無効にする
    notifier.replaceSession(user.id); // 前の端末に知らせて、ログイン画面に戻す

    // 有効な時間は、ログインしたときの設定で決める。あとで設定を変えても、このログインには効かない（SETTINGS-104）
    const expiresAt = new Date(deps.clock.now().getTime() + (await deps.loginHours()) * HOUR_MS);
    const token = tokens.issue({ userId: user.id, username: user.username, role: user.role, sid, expiresAt });
    return { kind: 'done', token, user: { id: user.id, username: user.username, role: user.role } };
  };
}

/**
 * ログインが無効になった理由。
 *   INVALID_TOKEN … 偽の・壊れたトークン
 *   EXPIRED       … ログインが有効な時間を過ぎた（AUTH-004）
 *   REPLACED      … 同じアカウントで、後から別の端末がログインした（AUTH-010）
 *   RESTARTED     … 運行管理システムを再起動する前のログイン（AUTH-012）
 *   PASSWORD_CHANGED … パスワードが変わる前のログイン（AUTH-030・040）
 *   USER_GONE     … 削除された利用者（トークンの期限内でも使えなくする）
 */
export type AuthRejection = 'INVALID_TOKEN' | 'EXPIRED' | 'REPLACED' | 'RESTARTED' | 'PASSWORD_CHANGED' | 'USER_GONE';

export type AuthCheck = { kind: 'ok'; user: AuthUser } | { kind: 'rejected'; reason: AuthRejection; userId?: string };

/**
 * トークンを確かめ、その利用者が今も DB にいるか確かめて、最新のユーザー名・役割を返す（役割の変更は次の操作からすぐ効く。AUTH-005）。
 * 使えないときは、理由を返す
 */
export function makeAuthenticate(deps: { users: Users; tokens: Tokens; sessions: LoginSessions; clock: Clock }) {
  return async (token: string): Promise<AuthCheck> => {
    const claims = deps.tokens.read(token);
    if (!claims) return { kind: 'rejected', reason: 'INVALID_TOKEN' };
    const { userId } = claims;
    if (deps.clock.now().getTime() >= claims.expiresAt.getTime()) return { kind: 'rejected', reason: 'EXPIRED', userId };
    const session = deps.sessions.check(userId, claims.sid);
    if (session === 'unknown') return { kind: 'rejected', reason: 'RESTARTED', userId };
    if (session === 'replaced') return { kind: 'rejected', reason: 'REPLACED', userId };
    if (session === 'passwordChanged') return { kind: 'rejected', reason: 'PASSWORD_CHANGED', userId };
    const user = await deps.users.findAuthUser(userId);
    return user ? { kind: 'ok', user } : { kind: 'rejected', reason: 'USER_GONE', userId };
  };
}

export type Authenticate = ReturnType<typeof makeAuthenticate>;

/**
 * 本人のパスワードと合うか（設定の変更のサインに使う。SETTINGS-030・032・075）。利用者がいなくても同じ時間をかけて false。
 * 間違えても数えず、ロックしない（2026-12-04 に決めた）
 */
export function makeCheckPassword(deps: { users: Users; passwords: Passwords }) {
  const { users, passwords } = deps;
  return async (userId: string, password: string): Promise<boolean> => {
    const user = await users.findCredentialsById(userId);
    return passwords.matches(password, user?.passwordHash ?? null);
  };
}
