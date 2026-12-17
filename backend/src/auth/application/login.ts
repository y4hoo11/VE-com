// auth/application/login.ts
// ログインと、ログインの確認（HTTP と Socket.IO の両方で使う）。前は auth/authController.ts・auth/middleware/auth.ts。
//   - 同時にログインできるのは1端末だけ（後からログインした方が有効）。ただし前の端末が手動操縦中なら、新しいログインを断る（操縦を途中で切らないため）
//   - 存在しないユーザー名でも同じ時間をかけて照合する（応答時間の差から「そのユーザー名が存在するか」を推測させない）
//   - 「ユーザー名が違う」「パスワードが違う」を区別しない
import type { AuthNotifier, AuthUser, LoginSessions, Passwords, Tokens, Users } from './ports';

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

    const token = tokens.issue({ userId: user.id, username: user.username, role: user.role, sid }, { expiresInSeconds: (await deps.loginHours()) * 60 * 60 });
    return { kind: 'done', token, user: { id: user.id, username: user.username, role: user.role } };
  };
}

/**
 * トークンを確かめ、その利用者が今も DB にいるか確かめて、最新のユーザー名・役割を返す。次のときは null：
 *   - 不正・期限切れのトークン
 *   - 削除された利用者（トークンの期限内でも使えなくする）。役割の変更もすぐ反映される
 *   - 同じアカウントで、後から別の端末がログインした（前の端末のトークン）
 */
export function makeAuthenticate(deps: { users: Users; tokens: Tokens; sessions: LoginSessions }) {
  return async (token: string): Promise<AuthUser | null> => {
    const claims = deps.tokens.read(token);
    if (!claims) return null;
    if (!deps.sessions.isCurrent(claims.userId, claims.sid)) return null;
    return deps.users.findAuthUser(claims.userId);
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
