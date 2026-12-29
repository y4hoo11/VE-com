// auth/inbound/userCommand.ts
// 利用者を作るコマンド（backend/prisma/createUser.ts）と、パスワードを設定し直すコマンド（backend/prisma/resetPassword.ts）の入力の確かめ。
// DB に触れる前に、ここで断る。ユーザー名とパスワードは、運行管理システムで追加するとき（POST /api/users）と同じ決まり・同じ文で断る（AUTH-022・024・045）
import { isRole, isValidPassword, readUsername } from '../application/userInput';
import type { DuplicateField, Role } from '../application/ports';
import { DUPLICATE_MESSAGES, USER_REFUSALS } from '../wording';

export const USER_COMMAND_USAGE = '使い方: npm run user:create -w backend -- <ユーザー名> [ADMIN|OPERATOR|VIEWER]';
export const RESET_PASSWORD_USAGE = '使い方: npm run user:reset-password -w backend -- <ユーザー名>';

/** もういる利用者を作ろうとしたとき（AUTH-043）・いない利用者のパスワードを設定し直そうとしたとき（AUTH-045）に出す文 */
export const USER_COMMAND_REFUSALS = {
  exists: DUPLICATE_MESSAGES.username,
  notFound: USER_REFUSALS.USER_NOT_FOUND.error,
};

/**
 * 作るときに、ほかの人と同じユーザー名・メールアドレスだったときの文。
 * メールアドレスはコマンドが決める（userCommandEmail）ので、打った人に分かるよう、文に添える
 */
export function userCommandDuplicateMessage(field: DuplicateField, email: string): string {
  return field === 'email' ? `${DUPLICATE_MESSAGES.email}（${email}）` : DUPLICATE_MESSAGES.username;
}

export type UserCommandArgs = { kind: 'error'; message: string } | { kind: 'ok'; username: string; role: Role };

/** 利用者を作るコマンドの引数（ユーザー名と役割）を読む。だめなら、出して止まる文を返す */
export function readUserCommandArgs(args: readonly string[]): UserCommandArgs {
  const [usernameArg, roleArg] = args;
  if (usernameArg === undefined || usernameArg === '') return { kind: 'error', message: USER_COMMAND_USAGE };
  const username = readUsername(usernameArg);
  if (!username) return { kind: 'error', message: USER_REFUSALS.INVALID_USERNAME.error };
  const role = roleArg ? roleArg.toUpperCase() : 'OPERATOR';
  if (!isRole(role)) return { kind: 'error', message: `不正なロールです: ${roleArg}（ADMIN / OPERATOR / VIEWER のいずれか）` };
  return { kind: 'ok', username, role };
}

export type ResetPasswordArgs = { kind: 'error'; message: string } | { kind: 'ok'; username: string };

/** パスワードを設定し直すコマンドの引数（ユーザー名だけ）を読む。だめなら、出して止まる文を返す */
export function readResetPasswordArgs(args: readonly string[]): ResetPasswordArgs {
  const [usernameArg, ...rest] = args;
  if (usernameArg === undefined || usernameArg === '' || rest.length > 0) return { kind: 'error', message: RESET_PASSWORD_USAGE };
  const username = readUsername(usernameArg);
  if (!username) return { kind: 'error', message: USER_REFUSALS.INVALID_USERNAME.error };
  return { kind: 'ok', username };
}

/** 入力されたパスワードを確かめる。だめなら、出して止まる文を返す（良ければ null） */
export function userCommandPasswordError(password: string): string | null {
  return isValidPassword(password) ? null : USER_REFUSALS.INVALID_PASSWORD.error;
}

/** コマンドで作る利用者のメールアドレス（メールアドレスはログインに使わないので、仮の値） */
export const userCommandEmail = (username: string) => `${username}@ve-con.local`;
