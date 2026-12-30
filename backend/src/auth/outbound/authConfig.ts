// auth/outbound/authConfig.ts
// 認証の設定（前は auth/config/auth.ts）。トークンの署名の出口が使う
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
