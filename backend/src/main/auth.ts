// main/auth.ts
// 認証（auth）を組み立てる（DI）。出口の実装をポートに差し、ユースケースと入口を作る。業務のルールは書かない（docs/architecture.md の 11・12章）。
// 手動操縦中かは遠隔操作に問い合わせる（認証から遠隔操作を import しない）
import { prisma } from '../shared/config/database';
import { socketServer } from '../shared/socketServer';
import { makeAuthenticate, makeCheckPassword, makeLogin } from '../auth/application/login';
import { makeManageUsers } from '../auth/application/manageUsers';
import { PrismaUsers } from '../auth/outbound/prismaUsers';
import { BcryptPasswords } from '../auth/outbound/bcryptPasswords';
import { JwtTokens } from '../auth/outbound/jwtTokens';
import { InMemoryLoginSessions } from '../auth/outbound/inMemoryLoginSessions';
import { makeAuthHttpHandlers } from '../auth/inbound/httpHandlers';
import { makeRequireAuth, requireRole } from '../auth/inbound/middleware';
import type { AuthNotifier } from '../auth/application/ports';
import { remoteOperation } from './remoteOperation';

function createAuth() {
  // ---- 出口 ----
  const users = new PrismaUsers(prisma);
  const passwords = new BcryptPasswords();
  const tokens = new JwtTokens();
  const sessions = new InMemoryLoginSessions();
  const notifier: AuthNotifier = {
    usersChanged: () => socketServer.broadcast('users:changed'),
    replaceSession: (userId) => socketServer.replaceSession(userId),
    disconnectUser: (userId) => socketServer.disconnectUser(userId),
  };

  // ---- ユースケース ----
  const authenticate = makeAuthenticate({ users, tokens, sessions });
  const login = makeLogin({ users, passwords, tokens, sessions, notifier, isUserDriving: remoteOperation.isUserDriving });

  return {
    /** トークンを確かめて利用者を返す（HTTP の requireAuth と、Socket.IO の接続の確認。main/server.ts が渡す） */
    authenticate,
    requireAuth: makeRequireAuth(authenticate),
    requireRole,
    /** 本人のパスワードと合うか（設定の変更のサイン。main/settings.ts が渡す） */
    checkPassword: makeCheckPassword({ users, passwords }),
    httpHandlers: makeAuthHttpHandlers({ login, users: makeManageUsers({ users, passwords, notifier }) }),
  };
}

export const auth = createAuth();
