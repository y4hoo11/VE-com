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

/// <reference types="node" />
import { Prisma, PrismaClient } from '@prisma/client';
import bcrypt from 'bcryptjs';
import { askLine } from './askLine';
import { readUserCommandArgs, USER_COMMAND_REFUSALS, userCommandEmail, userCommandPasswordError } from '../src/auth/inbound/userCommand';

const prisma = new PrismaClient();

/** 文を出して止まる */
function refuse(message: string): never {
  console.error(message);
  process.exit(1);
}

async function main() {
  const args = readUserCommandArgs(process.argv.slice(2));
  if (args.kind === 'error') refuse(args.message);
  const { username, role } = args;

  // パスワードを聞く前に断る（AUTH-043）
  if (await prisma.user.findUnique({ where: { username } })) refuse(USER_COMMAND_REFUSALS.exists);

  const password = await askLine(`${username} のパスワード（8〜72文字）: `);
  const passwordError = userCommandPasswordError(password);
  if (passwordError) refuse(passwordError);

  try {
    await prisma.user.create({
      data: {
        username,
        email: userCommandEmail(username), // メールは現状ログインに使わないため仮の値
        passwordHash: await bcrypt.hash(password, 10),
        role,
      },
    });
  } catch (e) {
    // パスワードを入力している間に、同じ名前の利用者が作られた
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') refuse(USER_COMMAND_REFUSALS.exists);
    throw e;
  }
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
