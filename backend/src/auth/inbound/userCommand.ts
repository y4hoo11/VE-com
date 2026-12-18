// auth/inbound/userCommand.ts
// 利用者を作るコマンド（backend/prisma/createUser.ts）の入力の確かめ。DB に触れる前に、ここで断る。
// ユーザー名とパスワードは、運行管理システムで追加するとき（POST /api/users）と同じ決まり・同じ文で断る（AUTH-022・024）
import { isRole, isValidPassword, readUsername } from '../application/userInput';
import type { Role } from '../application/ports';
import { USER_REFUSALS } from '../wording';

export const USER_COMMAND_USAGE = '使い方: npm run user:create -w backend -- <ユーザー名> [ADMIN|OPERATOR|VIEWER]';

export type UserCommandArgs =
  | { kind: 'error'; message: string }
  /** roleGiven … 役割を指定したか（既にいる利用者のパスワードを変えるとき、指定が無ければ役割は変えない） */
  | { kind: 'ok'; username: string; role: Role; roleGiven: boolean };

/** コマンドの引数（ユーザー名と役割）を読む。だめなら、出して止まる文を返す */
export function readUserCommandArgs(args: readonly string[]): UserCommandArgs {
  const [usernameArg, roleArg] = args;
  if (usernameArg === undefined || usernameArg === '') return { kind: 'error', message: USER_COMMAND_USAGE };
  const username = readUsername(usernameArg);
  if (!username) return { kind: 'error', message: USER_REFUSALS.INVALID_USERNAME.error };
  const role = roleArg ? roleArg.toUpperCase() : 'OPERATOR';
  if (!isRole(role)) return { kind: 'error', message: `不正なロールです: ${roleArg}（ADMIN / OPERATOR / VIEWER のいずれか）` };
  return { kind: 'ok', username, role, roleGiven: Boolean(roleArg) };
}

/** 入力されたパスワードを確かめる。だめなら、出して止まる文を返す（良ければ null） */
export function userCommandPasswordError(password: string): string | null {
  return isValidPassword(password) ? null : USER_REFUSALS.INVALID_PASSWORD.error;
}

/** コマンドで作る利用者のメールアドレス（メールアドレスはログインに使わないので、仮の値） */
export const userCommandEmail = (username: string) => `${username}@ve-con.local`;
