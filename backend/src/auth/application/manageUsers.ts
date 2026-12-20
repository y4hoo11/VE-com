// auth/application/manageUsers.ts
// 利用者の管理（一覧・追加・変更・削除。管理者だけ。役割は入口の HTTP のルートで確かめる）と、自分の情報・パスワードの変更。前は auth/userController.ts。
// 管理者が1人もいなくなる操作は断る（誰も管理できなくなるため）。ほぼ同時に来ても、確かめと書き換えを1つずつ順に行う（AUTH-029）
import { isRole, isValidPassword, readEmail, readUsername } from './userInput';
import type { AuthNotifier, LoginSessions, Passwords, PublicUser, Role, UserChange, Users, DuplicateField } from './ports';

export type UserRefusal =
  | 'INVALID_USERNAME'
  | 'INVALID_EMAIL'
  | 'INVALID_ROLE'
  | 'INVALID_PASSWORD'
  | 'USER_NOT_FOUND'
  | 'OWN_ROLE'
  | 'LAST_ADMIN_ROLE'
  | 'LAST_ADMIN_DELETE'
  | 'DELETE_SELF'
  | 'CURRENT_PASSWORD_REQUIRED'
  | 'SAME_PASSWORD'
  | 'WRONG_CURRENT_PASSWORD';

export type UserResult<T> = { kind: 'refused'; reason: UserRefusal } | { kind: 'duplicate'; field: DuplicateField } | { kind: 'done'; value: T };

const refused = (reason: UserRefusal) => ({ kind: 'refused', reason }) as const;

type UserBody = { username?: unknown; email?: unknown; role?: unknown; password?: unknown };

export function makeManageUsers(deps: { users: Users; passwords: Passwords; notifier: AuthNotifier; sessions: LoginSessions }) {
  const { users, passwords, notifier, sessions } = deps;

  const isLastAdmin = async (from: Users, userId: string) => {
    const admins = await from.adminIds();
    return admins.length === 1 && admins[0] === userId;
  };

  return {
    list: (): Promise<PublicUser[]> => users.list(),

    async create(body: UserBody): Promise<UserResult<PublicUser>> {
      const username = readUsername(body.username);
      const email = readEmail(body.email);
      if (!username) return refused('INVALID_USERNAME');
      if (!email) return refused('INVALID_EMAIL');
      if (!isRole(body.role)) return refused('INVALID_ROLE');
      if (!isValidPassword(body.password)) return refused('INVALID_PASSWORD');
      const result = await users.create({ username, email, role: body.role, passwordHash: await passwords.hash(body.password) });
      if (result.kind === 'duplicate') return result;
      notifier.usersChanged();
      return { kind: 'done', value: result.user };
    },

    /**
     * password を入れると、その利用者のパスワードを再設定する（忘れたとき用）。その人のログインを使えなくし、ログイン中の端末をすぐログアウトさせる（AUTH-040）。
     * 役割が変わったら、その人の画面を再接続させる
     */
    async update(actorId: string | undefined, id: string, body: UserBody): Promise<UserResult<PublicUser>> {
      const change: UserChange = {};
      if (body.username !== undefined) {
        const username = readUsername(body.username);
        if (!username) return refused('INVALID_USERNAME');
        change.username = username;
      }
      if (body.email !== undefined) {
        const email = readEmail(body.email);
        if (!email) return refused('INVALID_EMAIL');
        change.email = email;
      }
      if (body.role !== undefined) {
        if (!isRole(body.role)) return refused('INVALID_ROLE');
        change.role = body.role;
      }
      if (body.password !== undefined && body.password !== '') {
        if (!isValidPassword(body.password)) return refused('INVALID_PASSWORD');
        change.passwordHash = await passwords.hash(body.password);
      }

      const apply = async (from: Users): Promise<UserResult<PublicUser> & { roleChanged?: boolean }> => {
        const currentRole: Role | null = await from.findRole(id);
        if (!currentRole) return refused('USER_NOT_FOUND');
        const roleChanged = change.role !== undefined && change.role !== currentRole;
        if (roleChanged && id === actorId) return refused('OWN_ROLE');
        if (roleChanged && currentRole === 'ADMIN' && (await isLastAdmin(from, id))) return refused('LAST_ADMIN_ROLE');
        const result = await from.update(id, change);
        if (result.kind === 'duplicate') return result;
        return { kind: 'done', value: result.user, roleChanged };
      };
      // 役割を変えるときだけ、確かめてから書き換えるまでを、管理者を減らすほかの操作と1つずつ順に行う（AUTH-029）。
      // 名前・メールアドレス・パスワードだけの変更は管理者の数を変えないので、ロックを取らない
      const outcome = change.role === undefined ? await apply(users) : await users.withAdminsLocked(apply);
      if (outcome.kind !== 'done') return outcome;
      notifier.usersChanged();
      if (change.passwordHash !== undefined && id === actorId) {
        // 管理者が自分のパスワードを設定し直した：自分でパスワードを変えたときと同じく、今の端末のログインは続ける（AUTH-030）
        sessions.passwordChanged(id, { keepCurrent: true });
      } else if (change.passwordHash !== undefined) {
        sessions.passwordChanged(id, { keepCurrent: false });
        notifier.passwordChanged(id); // ログアウトさせるので、役割が変わっていても再接続させない
        return { kind: 'done', value: outcome.value };
      }
      if (outcome.roleChanged) notifier.disconnectUser(id);
      return { kind: 'done', value: outcome.value };
    },

    /** 作成したタスク・変更した設定は残る（作成者・変更者の欄が空になる）。ログイン中なら、すぐにログイン画面へ戻す */
    async remove(actorId: string | undefined, id: string): Promise<UserResult<null>> {
      if (id === actorId) return refused('DELETE_SELF');
      // 管理者2人がほぼ同時に互いを削除しても、後の削除は先の削除のあとの管理者の数で確かめる（AUTH-029）
      const outcome = await users.withAdminsLocked(async (locked): Promise<UserResult<null>> => {
        const role = await locked.findRole(id);
        if (!role) return refused('USER_NOT_FOUND');
        if (role === 'ADMIN' && (await isLastAdmin(locked, id))) return refused('LAST_ADMIN_DELETE');
        await locked.delete(id);
        return { kind: 'done', value: null };
      });
      if (outcome.kind !== 'done') return outcome;
      notifier.usersChanged();
      notifier.disconnectUser(id);
      return outcome;
    },

    /** ログイン中の利用者（メールアドレス・登録日も含む） */
    me: (id: string): Promise<PublicUser | null> => users.findPublic(id),

    /** 本人が自分のパスワードを変える。変えた端末のログインは続け、ほかのログイン（前に使っていた端末など）は使えなくする（AUTH-030） */
    async changeMyPassword(id: string, body: { currentPassword?: unknown; newPassword?: unknown }): Promise<UserResult<null>> {
      const { currentPassword, newPassword } = body;
      if (typeof currentPassword !== 'string' || !currentPassword) return refused('CURRENT_PASSWORD_REQUIRED');
      if (!isValidPassword(newPassword)) return refused('INVALID_PASSWORD');
      if (newPassword === currentPassword) return refused('SAME_PASSWORD');
      const user = await users.findCredentialsById(id);
      if (!user) return refused('USER_NOT_FOUND');
      if (!(await passwords.matches(currentPassword, user.passwordHash))) return refused('WRONG_CURRENT_PASSWORD');
      await users.setPasswordHash(user.id, await passwords.hash(newPassword));
      sessions.passwordChanged(user.id, { keepCurrent: true });
      return { kind: 'done', value: null };
    },
  };
}

export type ManageUsers = ReturnType<typeof makeManageUsers>;
