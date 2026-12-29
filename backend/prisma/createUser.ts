// prisma/createUser.ts
// チームメンバーのアカウントを作成するスクリプト。もういる利用者は断る（AUTH-043）
// もういる利用者のパスワードを設定し直すときは、prisma/resetPassword.ts（npm run user:reset-password）を使う
//
// 使い方（ルートフォルダで実行）:
//   npm run user:create -w backend -- <ユーザー名> [ロール]
//   例) npm run user:create -w backend -- megi
//       npm run user:create -w backend -- megi ADMIN
// パスワードは実行後に入力を求められます（コマンド履歴に残さないため）
// ロール: ADMIN / OPERATOR / VIEWER（省略時は OPERATOR）
// ユーザー名とパスワードは、運行管理システムで追加するときと同じ決まりで断る（src/auth/inbound/userCommand.ts。AUTH-024）
// DB への書き込みとハッシュは、運行管理システムと同じもの（PrismaUsers・BcryptPasswords）を使う

/// <reference types="node" />
import { PrismaClient } from '@prisma/client';
import { askLine, refuse } from './commandIo';
import { PrismaUsers } from '../src/auth/outbound/prismaUsers';
import { BcryptPasswords } from '../src/auth/outbound/bcryptPasswords';
import {
  readUserCommandArgs,
  USER_COMMAND_REFUSALS,
  userCommandDuplicateMessage,
  userCommandEmail,
  userCommandPasswordError,
} from '../src/auth/inbound/userCommand';

const prisma = new PrismaClient();

async function main() {
  const args = readUserCommandArgs(process.argv.slice(2));
  if (args.kind === 'error') refuse(args.message);
  const { username, role } = args;
  const users = new PrismaUsers(prisma);

  // パスワードを聞く前に断る（AUTH-043）
  if (await users.findCredentialsByUsername(username)) refuse(USER_COMMAND_REFUSALS.exists);

  const password = await askLine(`${username} のパスワード（8〜72文字）: `);
  const passwordError = userCommandPasswordError(password);
  if (passwordError) refuse(passwordError);

  const email = userCommandEmail(username); // メールは現状ログインに使わないため仮の値
  const result = await users.create({ username, email, role, passwordHash: await new BcryptPasswords().hash(password) });
  // パスワードを入力している間に同じ名前の利用者が作られた、または、ほかの人がこのメールアドレスを使っている
  if (result.kind === 'duplicate') refuse(userCommandDuplicateMessage(result.field, email));
  console.log(`✅ ${username} を作成しました（ロール: ${role}）`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
