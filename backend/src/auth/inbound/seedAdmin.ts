// auth/inbound/seedAdmin.ts
// 初期データを入れるコマンド（backend/prisma/seed.ts・npm run db:seed）で作る管理者「admin」のパスワードを決める（AUTH-013）。DB に触れる前に、ここで決める。
//   - SEED_ADMIN_PASSWORD を指定してあれば、それにする
//   - 指定していなければ、開発では「admin123」にする。本番（NODE_ENV=production）では、初期データを入れずに止める（2026-12-04・2026-12-19 に決めた）
import { SEED_MESSAGES } from '../wording';

/** 開発で、パスワードを指定していないときの管理者のパスワード */
export const DEV_ADMIN_PASSWORD = 'admin123';

export type SeedAdminPassword = { kind: 'ok'; password: string } | { kind: 'error'; message: string };

export function seedAdminPassword(env: { NODE_ENV?: string; SEED_ADMIN_PASSWORD?: string }): SeedAdminPassword {
  if (env.SEED_ADMIN_PASSWORD) return { kind: 'ok', password: env.SEED_ADMIN_PASSWORD };
  if (env.NODE_ENV === 'production') return { kind: 'error', message: SEED_MESSAGES.ADMIN_PASSWORD_REQUIRED };
  return { kind: 'ok', password: DEV_ADMIN_PASSWORD };
}
