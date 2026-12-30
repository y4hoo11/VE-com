// prisma/commandIo.ts
// 利用者のコマンド（createUser.ts・resetPassword.ts）の入出力。パスワードを1行聞く・文を出して止まる
// パスワードは、コマンドの履歴に残さないため、引数ではなく入力で受け取る

/// <reference types="node" />
import readline from 'readline';

/** コマンドが断ったこと。runCommand が文を出し、終了コードを 1 にする */
class Refusal extends Error {}

/** 文を出して止まる（DB の接続を閉じてから終わるよう、process.exit はしない） */
export function refuse(message: string): never {
  throw new Refusal(message);
}

/** 1行聞く。1行も来ないまま入力が終わったら（Ctrl+D など）、断る */
export const askLine = (question: string): Promise<string> => {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  return new Promise((resolve, reject) => {
    let answered = false;
    rl.question(question, (answer) => {
      answered = true;
      rl.close();
      resolve(answer);
    });
    rl.on('close', () => {
      if (!answered) reject(new Refusal('\nパスワードが入力されませんでした'));
    });
  });
};

/** main を動かし、断ったら文を、思わぬエラーならその中身を出して、終了コードを 1 にする。最後に done（DB の接続を閉じる）を呼ぶ */
export function runCommand(main: () => Promise<void>, done: () => Promise<void>): void {
  main()
    .catch((e: unknown) => {
      console.error(e instanceof Refusal ? e.message : e);
      process.exitCode = 1;
    })
    .finally(done);
}
