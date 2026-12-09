// auth/outbound/authConfig.ts
// 認証の設定（前は auth/config/auth.ts）。トークンの署名とパスワードのハッシュの出口が使う
import dotenv from 'dotenv';
import { log } from '../log';

dotenv.config();

// トークンの署名に使う秘密の文字列。漏れると誰でもトークンを偽造できるため、.env で管理する
const secret = process.env.JWT_SECRET;

if (!secret) {
  log.error({ event: 'CONFIG_MISSING', msg: '環境変数 JWT_SECRET が設定されていません。backend/.env に追加してください', detail: { name: 'JWT_SECRET' } });
  process.exit(1);
}

export const JWT_SECRET: string = secret;

// ログインが有効な時間は、設定「ログインが有効な時間」（既定 12 時間）で決める（AUTH-001・007。main/auth.ts が渡す）

// パスワードハッシュの強さ（大きいほど安全だが遅い。10〜12が一般的）
export const BCRYPT_ROUNDS = 10;
