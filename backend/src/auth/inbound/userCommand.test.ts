// 利用者を作るコマンド・パスワードを設定し直すコマンドの入力の確かめ（userCommand.ts）の単体テスト。断る文は、運行管理システムで追加するとき（AUTH-022）と同じ
import { describe, expect, test } from 'vitest';
import {
  readResetPasswordArgs,
  readUserCommandArgs,
  RESET_PASSWORD_USAGE,
  USER_COMMAND_USAGE,
  userCommandDuplicateMessage,
  userCommandEmail,
  userCommandPasswordError,
} from './userCommand';

const USERNAME_ERROR = 'ユーザー名は空白なしの 1〜32 文字にしてください';
const PASSWORD_ERROR = 'パスワードは 8〜72 文字にしてください';

describe('AUTH-024 利用者を作るコマンドは、運行管理システムで追加するときと同じ決まりで断る', () => {
  test.each([
    { name: '空白を含む「suzu ki」', username: 'suzu ki' },
    { name: '33文字', username: 'a'.repeat(33) },
  ])('ユーザー名が $name なら断る', ({ username }) => {
    expect(readUserCommandArgs([username])).toEqual({ kind: 'error', message: USERNAME_ERROR });
  });

  test.each([
    { name: '7文字「pass123」', password: 'pass123' },
    { name: '73文字', password: 'a'.repeat(73) },
  ])('パスワードが $name なら断る', ({ password }) => {
    expect(userCommandPasswordError(password)).toBe(PASSWORD_ERROR);
  });

  test('32文字のユーザー名、8文字・72文字のパスワードは通す', () => {
    expect(readUserCommandArgs(['a'.repeat(32)])).toEqual({ kind: 'ok', username: 'a'.repeat(32), role: 'OPERATOR' });
    expect(userCommandPasswordError('password')).toBeNull();
    expect(userCommandPasswordError('a'.repeat(72))).toBeNull();
  });
});

describe('利用者を作るコマンドの引数', () => {
  test('ユーザー名が無ければ使い方を出す', () => {
    expect(readUserCommandArgs([])).toEqual({ kind: 'error', message: USER_COMMAND_USAGE });
  });

  test('役割は大文字・小文字を問わず読み、無い役割は断る', () => {
    expect(readUserCommandArgs(['suzuki', 'admin'])).toEqual({ kind: 'ok', username: 'suzuki', role: 'ADMIN' });
    expect(readUserCommandArgs(['suzuki', 'boss'])).toEqual({ kind: 'error', message: '不正なロールです: boss（ADMIN / OPERATOR / VIEWER のいずれか）' });
  });

  test('メールアドレスは「ユーザー名@ve-con.local」', () => {
    expect(userCommandEmail('suzuki')).toBe('suzuki@ve-con.local');
  });

  test('ほかの人と同じだったとき、ユーザー名ならユーザー名の文を、メールアドレスならその文にメールアドレスを添えて出す', () => {
    expect(userCommandDuplicateMessage('username', 'suzuki@ve-con.local')).toBe('そのユーザー名はすでに使われています');
    expect(userCommandDuplicateMessage('email', 'suzuki@ve-con.local')).toBe('そのメールアドレスはすでに使われています（suzuki@ve-con.local）');
  });
});

describe('パスワードを設定し直すコマンドの引数', () => {
  test('ユーザー名だけを読む', () => {
    expect(readResetPasswordArgs(['suzuki'])).toEqual({ kind: 'ok', username: 'suzuki' });
  });

  test('ユーザー名が無い・ほかの引数もあるなら、使い方を出す（役割は、このコマンドでは変えない）', () => {
    expect(readResetPasswordArgs([])).toEqual({ kind: 'error', message: RESET_PASSWORD_USAGE });
    expect(readResetPasswordArgs([''])).toEqual({ kind: 'error', message: RESET_PASSWORD_USAGE });
    expect(readResetPasswordArgs(['suzuki', 'ADMIN'])).toEqual({ kind: 'error', message: RESET_PASSWORD_USAGE });
  });

  test('ユーザー名は、利用者を作るコマンドと同じ決まりで断る', () => {
    expect(readResetPasswordArgs(['suzu ki'])).toEqual({ kind: 'error', message: USERNAME_ERROR });
  });
});
