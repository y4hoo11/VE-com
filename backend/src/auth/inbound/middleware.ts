// auth/inbound/middleware.ts
// HTTP と画面の接続（Socket.IO）のログインの確認（前は auth/middleware/auth.ts）。
//   - requireAuth … 「Authorization: Bearer <トークン>」を確かめ、OK なら req.user を入れる
//   - requireRole … 役割で通すかを決める（requireAuth の後に使う）。
//     どの操作をどの役割に許すかは、各コンテキストのルール（docs/architecture.md の 10章）。今は main/routes.ts のルートに並べ、
//     この関数は「並べた役割に入っているか」を見るだけにする（入口で、ユースケースより前に 403 を返す。前と同じ順番）
//   - makeSocketAuthenticate … 画面の接続の確認（shared/socketServer.ts に渡す形にする）
// ログインが無効なら、理由を開発者向けの記録に残し、作業者に知らせる文（あれば）を返す。画面はその文をログインの画面に出す（AUTH-004・010・012）
import type { Request, Response, NextFunction } from 'express';
import type { AuthCheck, AuthRejection, Authenticate } from '../application/login';
import type { Role } from '../application/ports';
import { AUTH_MIDDLEWARE_MESSAGES as M, SESSION_NOTICES } from '../wording';
import { log } from '../log';
import { httpFailure } from '../../shared/outbound/logEntries';

const noticeFor = (reason: AuthRejection): string | undefined => (reason in SESSION_NOTICES ? SESSION_NOTICES[reason as keyof typeof SESSION_NOTICES] : undefined);

function logRejected(result: Extract<AuthCheck, { kind: 'rejected' }>, via: 'http' | 'socket') {
  log.info({ event: 'LOGIN_REJECTED', msg: `ログインが無効なので断った（${result.reason}）`, userId: result.userId, detail: { reason: result.reason, via } });
}

export function makeRequireAuth(authenticate: Authenticate) {
  return async (req: Request, res: Response, next: NextFunction) => {
    const header = req.headers.authorization;
    const token = header?.startsWith('Bearer ') ? header.slice(7) : undefined;
    if (!token) return res.status(401).json({ error: M.noToken });

    try {
      const result = await authenticate(token);
      if (result.kind === 'rejected') {
        logRejected(result, 'http');
        const notice = noticeFor(result.reason);
        return res.status(401).json(notice ? { error: notice, notice } : { error: M.invalidToken });
      }
      req.user = result.user;
      next();
    } catch (error) {
      log.error({ ...httpFailure('API の認証の確かめが失敗した', error, req), event: 'AUTH_CHECK_FAILED' });
      res.status(500).json({ error: M.failed });
    }
  };
}

/** 画面の接続の確認（main/server.ts が shared/socketServer.ts に渡す） */
export function makeSocketAuthenticate(authenticate: Authenticate) {
  return async (token: string) => {
    const result = await authenticate(token);
    if (result.kind === 'ok') return { ok: true as const, user: result.user };
    logRejected(result, 'socket');
    return { ok: false as const, notice: noticeFor(result.reason) };
  };
}

/** 例: router.delete('/users/:id', requireRole('ADMIN'), users.remove) */
export const requireRole =
  (...roles: Role[]) =>
  (req: Request, res: Response, next: NextFunction) => {
    if (!req.user || !roles.includes(req.user.role)) return res.status(403).json({ error: M.forbidden });
    next();
  };
