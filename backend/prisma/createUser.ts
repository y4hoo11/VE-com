// prisma/createUser.ts
// チームメンバーのアカウントを作成（または既存ユーザーのパスワードを変更）するスクリプト
//
// 使い方（ルートフォルダで実行）:
//   npm run user:create -w backend -- <ユーザー名> [ロール]
//   例) npm run user:create -w backend -- megi
//       npm run user:create -w backend -- megi ADMIN
// パスワードは実行後に入力を求められます（コマンド履歴に残さないため）
// ロール: ADMIN / OPERATOR / VIEWER（省略時は OPERATOR）
// ユーザー名とパスワードは、運行管理システムで追加するときと同じ決まりで断る（src/auth/inbound/userCommand.ts。AUTH-024）

/// <reference types="node" />
import { PrismaClient } from '@prisma/client';
import bcrypt from 'bcryptjs';
import readline from 'readline';
import { readUserCommandArgs, userCommandEmail, userCommandPasswordError } from '../src/auth/inbound/userCommand';

const prisma = new PrismaClient();

const ask = (question: string): Promise<string> => {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  return new Promise((resolve) => {
    rl.question(question, (answer) => {
      rl.close();
      resolve(answer);
    });
  });
};

async function main() {
  const args = readUserCommandArgs(process.argv.slice(2));
  if (args.kind === 'error') {
    console.error(args.message);
    process.exit(1);
  }
  const { username, role, roleGiven } = args;

  const password = await ask(`${username} のパスワード（8〜72文字）: `);
  const passwordError = userCommandPasswordError(password);
  if (passwordError) {
    console.error(passwordError);
    process.exit(1);
  }

  const passwordHash = await bcrypt.hash(password, 10);
  const existing = await prisma.user.findUnique({ where: { username } });

  if (existing) {
    await prisma.user.update({
      where: { id: existing.id },
      data: { passwordHash, ...(roleGiven ? { role } : {}) },
    });
    console.log(`✅ ${username} のパスワードを更新しました（ロール: ${roleGiven ? role : existing.role}）`);
  } else {
    await prisma.user.create({
      data: {
        username,
        email: userCommandEmail(username), // メールは現状ログインに使わないため仮の値
        passwordHash,
        role,
      },
    });
    console.log(`✅ ${username} を作成しました（ロール: ${role}）`);
  }
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
