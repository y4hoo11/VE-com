// prisma/askLine.ts
// 利用者のコマンド（createUser.ts・resetPassword.ts）で、パスワードを1行聞く。コマンドの履歴に残さないため、引数ではなく入力で受け取る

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
