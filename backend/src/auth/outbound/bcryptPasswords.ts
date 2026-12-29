// auth/outbound/bcryptPasswords.ts
// パスワードのハッシュ（Passwords の実装。bcrypt）
import bcrypt from 'bcryptjs';
import type { Passwords } from '../application/ports';

// パスワードハッシュの強さ（大きいほど安全だが遅い。10〜12が一般的）。利用者のコマンド（prisma/）も、このクラスでハッシュする
const BCRYPT_ROUNDS = 10;

export class BcryptPasswords implements Passwords {
  // 存在しないユーザー名でも照合処理の時間を揃えるためのダミーハッシュ（作るときに1回だけ作る）
  // （応答時間の差から「そのユーザー名が存在するか」を推測されないようにする）
  private readonly dummyHash = bcrypt.hashSync('dummy-password', BCRYPT_ROUNDS);

  hash(password: string) {
    return bcrypt.hash(password, BCRYPT_ROUNDS);
  }

  matches(password: string, hash: string | null) {
    return bcrypt.compare(password, hash ?? this.dummyHash);
  }
}
