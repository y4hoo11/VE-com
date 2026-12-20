// main/auth.ts
// 認証（auth）を組み立てる（DI）。出口の実装をポートに差し、ユースケースと入口を作る。業務のルールは書かない（docs/architecture.md の 11・12章）。
// 手動操縦中かは遠隔操作に問い合わせる（認証から遠隔操作を import しない）
import { LOGIN_HOURS_DEFAULT } from '@ve-con/domain';
import { prisma } from '../shared/config/database';
import { socketServer } from '../shared/socketServer';
import { makeAuthenticate, makeCheckPassword, makeLogin } from '../auth/application/login';
import { makeManageUsers } from '../auth/application/manageUsers';
import { PrismaUsers } from '../auth/outbound/prismaUsers';
import { BcryptPasswords } from '../auth/outbound/bcryptPasswords';
import { JwtTokens } from '../auth/outbound/jwtTokens';
import { InMemoryLoginSessions } from '../auth/outbound/inMemoryLoginSessions';
import { makeAuthHttpHandlers } from '../auth/inbound/httpHandlers';
import { makeRequireAuth, makeSocketAuthenticate, requireRole } from '../auth/inbound/middleware';
import { SESSION_NOTICES } from '../auth/wording';
import { systemClock } from '../shared/outbound/systemClock';
import type { AuthNotifier } from '../auth/application/ports';
import { remoteOperation } from './remoteOperation';

function createAuth() {
  // 設定「ログインが有効な時間」を読む口。設定（main/settings.ts）は認証を読み込む（サインの確かめ）ので、ここからは読み込まず、
  // 設定を組み立てたあとに useLoginHours で差し込んでもらう。差し込む前のログインは既定の 12 時間
  let readLoginHours: () => Promise<number> = async () => LOGIN_HOURS_DEFAULT;

  // ---- 出口 ----
  const users = new PrismaUsers(prisma);
  const passwords = new BcryptPasswords();
  const tokens = new JwtTokens();
  const sessions = new InMemoryLoginSessions();
  const notifier: AuthNotifier = {
    usersChanged: () => socketServer.broadcast('users:changed'),
    replaceSession: (userId) => socketServer.replaceSession(userId),
    disconnectUser: (userId) => socketServer.disconnectUser(userId),
    passwordChanged: (userId) => socketServer.endUserSessions(userId, { notice: SESSION_NOTICES.PASSWORD_CHANGED }),
  };

  // ---- ユースケース ----
  const clock = systemClock;
  const authenticate = makeAuthenticate({ users, tokens, sessions, clock });
  const login = makeLogin({ users, passwords, tokens, sessions, notifier, isUserDriving: remoteOperation.isUserDriving, loginHours: () => readLoginHours(), clock });

  return {
    /** 画面の接続（Socket.IO）の確認。main/server.ts が渡す */
    socketAuthenticate: makeSocketAuthenticate(authenticate),
    requireAuth: makeRequireAuth(authenticate),
    requireRole,
    /** 設定「ログインが有効な時間」を読む口を差し込む（main/settings.ts が呼ぶ） */
    useLoginHours(read: () => Promise<number>) {
      readLoginHours = read;
    },
    /** 本人のパスワードと合うか（設定の変更のサイン。main/settings.ts が渡す） */
    checkPassword: makeCheckPassword({ users, passwords }),
    httpHandlers: makeAuthHttpHandlers({ login, users: makeManageUsers({ users, passwords, notifier, sessions }) }),
  };
}

export const auth = createAuth();
