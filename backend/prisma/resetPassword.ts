// prisma/resetPassword.ts
// もういる利用者のパスワードを設定し直すスクリプト（AUTH-044）。役割は変えない。いない利用者は断る（AUTH-045）
// 管理者がパスワードを忘れ、画面で設定し直せる管理者もいないときの戻し方として使う
//
// 使い方（ルートフォルダで実行）:
//   npm run user:reset-password -w backend -- <ユーザー名>
// パスワードは実行後に入力を求められます（コマンド履歴に残さないため）
// 運行管理システムの外で動くので、その人のログイン中の端末はログアウトさせない

/// <reference types="node" />
import { PrismaClient } from '@prisma/client';
import bcrypt from 'bcryptjs';
import { askLine } from './askLine';
import { readResetPasswordArgs, USER_COMMAND_REFUSALS, userCommandPasswordError } from '../src/auth/inbound/userCommand';

const prisma = new PrismaClient();

/** 文を出して止まる */
function refuse(message: string): never {
  console.error(message);
  process.exit(1);
}

async function main() {
  const args = readResetPasswordArgs(process.argv.slice(2));
  if (args.kind === 'error') refuse(args.message);
  const { username } = args;

  // パスワードを聞く前に断る（AUTH-045）
  const user = await prisma.user.findUnique({ where: { username } });
  if (!user) refuse(USER_COMMAND_REFUSALS.notFound);

  const password = await askLine(`${username} の新しいパスワード（8〜72文字）: `);
  const passwordError = userCommandPasswordError(password);
  if (passwordError) refuse(passwordError);

  await prisma.user.update({ where: { id: user.id }, data: { passwordHash: await bcrypt.hash(password, 10) } });
  console.log(`✅ ${username} のパスワードを設定し直しました（ロール: ${user.role}）`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
