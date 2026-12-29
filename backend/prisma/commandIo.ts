// prisma/commandIo.ts
// 利用者のコマンド（createUser.ts・resetPassword.ts）の入出力。パスワードを1行聞く・文を出して止まる
// パスワードは、コマンドの履歴に残さないため、引数ではなく入力で受け取る

/// <reference types="node" />
import readline from 'readline';

export const askLine = (question: string): Promise<string> => {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  return new Promise((resolve) => {
    rl.question(question, (answer) => {
      rl.close();
      resolve(answer);
    });
  });
};

/** 文を出して止まる */
export function refuse(message: string): never {
  console.error(message);
  process.exit(1);
}
