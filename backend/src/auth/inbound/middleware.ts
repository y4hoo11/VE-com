// auth/inbound/middleware.ts
// HTTP のログインの確認（前は auth/middleware/auth.ts）。
//   - requireAuth … 「Authorization: Bearer <トークン>」を確かめ、OK なら req.user を入れる
//   - requireRole … 役割で通すかを決める（requireAuth の後に使う）。
//     どの操作をどの役割に許すかは、各コンテキストのルール（docs/architecture.md の 10章）。今は main/routes.ts のルートに並べ、
//     この関数は「並べた役割に入っているか」を見るだけにする（入口で、ユースケースより前に 403 を返す。前と同じ順番）
import type { Request, Response, NextFunction } from 'express';
import type { Authenticate } from '../application/login';
import type { Role } from '../application/ports';
import { AUTH_MIDDLEWARE_MESSAGES as M } from '../wording';
import { loggerFor, httpFailure } from '../../shared/outbound/logging';

const log = loggerFor('auth');

export function makeRequireAuth(authenticate: Authenticate) {
  return async (req: Request, res: Response, next: NextFunction) => {
    const header = req.headers.authorization;
    const token = header?.startsWith('Bearer ') ? header.slice(7) : undefined;
    if (!token) return res.status(401).json({ error: M.noToken });

    try {
      const user = await authenticate(token);
      if (!user) return res.status(401).json({ error: M.invalidToken });
      req.user = user;
      next();
    } catch (error) {
      log.error({ ...httpFailure('API の認証の確かめが失敗した', error, req), event: 'AUTH_CHECK_FAILED' });
      res.status(500).json({ error: M.failed });
    }
  };
}

/** 例: router.delete('/users/:id', requireRole('ADMIN'), users.remove) */
export const requireRole =
  (...roles: Role[]) =>
  (req: Request, res: Response, next: NextFunction) => {
    if (!req.user || !roles.includes(req.user.role)) return res.status(403).json({ error: M.forbidden });
    next();
  };
