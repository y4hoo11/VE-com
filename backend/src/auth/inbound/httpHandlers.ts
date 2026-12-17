// auth/inbound/httpHandlers.ts
// 認証の HTTP の入口（POST /api/login、GET/POST /api/users、PATCH/DELETE /api/users/:id、GET /api/me、PUT /api/me/password）。
// 前は auth/authController.ts・auth/userController.ts。受け取る → ユースケースを呼ぶ → 応答を作る。判断は持たない。
// 役割（利用者の管理は管理者だけ）は main/routes.ts のルートで確かめる
import type { Request, Response } from 'express';
import type { makeLogin } from '../application/login';
import type { ManageUsers, UserResult } from '../application/manageUsers';
import { DUPLICATE_MESSAGES, LOGIN_MESSAGES, ME_NOT_FOUND, USER_HTTP_FAILURES as F, USER_REFUSALS } from '../wording';
import { log } from '../log';
import { httpFailure } from '../../shared/outbound/logEntries';

type Failure = keyof typeof F;

/** 利用者の操作の結果 → 状態コードと本文 */
function presentUserResult<T>(result: UserResult<T>, ok: (value: T) => { status: number; body: unknown }, meNotFound = false): { status: number; body: unknown } {
  if (result.kind === 'duplicate') return { status: 409, body: { error: DUPLICATE_MESSAGES[result.field] } };
  if (result.kind === 'refused') {
    const { status, error } = meNotFound && result.reason === 'USER_NOT_FOUND' ? ME_NOT_FOUND : USER_REFUSALS[result.reason];
    return { status, body: { error } };
  }
  return ok(result.value);
}

export function makeAuthHttpHandlers(deps: { login: ReturnType<typeof makeLogin>; users: ManageUsers }) {
  const { users } = deps;

  const respond = async (req: Request, res: Response, failure: Failure, run: () => Promise<{ status: number; body: unknown }>) => {
    try {
      const { status, body } = await run();
      res.status(status).json(body);
    } catch (error) {
      log.error(httpFailure(F[failure].log, error, req));
      res.status(500).json({ error: F[failure].error });
    }
  };

  return {
    /**
     * POST /api/login  ボディ: { username, password }
     * 成功: { success: true, token, user: { id, username, role } }。失敗: { success: false, message }
     */
    login: async (req: Request, res: Response) => {
      try {
        const { username, password } = req.body ?? {};
        const result = await deps.login({ username, password });
        if (result.kind === 'refused') {
          const { status, message } = LOGIN_MESSAGES[result.reason];
          return res.status(status).json({ success: false, message });
        }
        res.json({ success: true, token: result.token, user: { id: result.user.id, username: result.user.username, role: result.user.role } });
      } catch (error) {
        log.error(httpFailure('ログインの処理が失敗した', error, req));
        res.status(500).json({ success: false, message: LOGIN_MESSAGES.failed });
      }
    },

    /** GET /api/users */
    list: (req: Request, res: Response) => respond(req, res, 'list', async () => ({ status: 200, body: await users.list() })),

    /** POST /api/users  ボディ: { username, email, role, password } */
    create: (req: Request, res: Response) =>
      respond(req, res, 'create', async () => presentUserResult(await users.create(req.body ?? {}), (user) => ({ status: 201, body: user }))),

    /** PATCH /api/users/:id  ボディ: { username?, email?, role?, password? } */
    update: (req: Request, res: Response) =>
      respond(req, res, 'update', async () => presentUserResult(await users.update(req.user?.id, String(req.params.id), req.body ?? {}), (user) => ({ status: 200, body: user }))),

    /** DELETE /api/users/:id */
    remove: (req: Request, res: Response) =>
      respond(req, res, 'remove', async () => presentUserResult(await users.remove(req.user?.id, String(req.params.id)), () => ({ status: 200, body: { ok: true } }))),

    /** GET /api/me  ログイン中の利用者（メールアドレス・登録日も含む） */
    me: (req: Request, res: Response) =>
      respond(req, res, 'me', async () => {
        const user = await users.me(req.user!.id);
        return user ? { status: 200, body: { user } } : { status: ME_NOT_FOUND.status, body: { error: ME_NOT_FOUND.error } };
      }),

    /** PUT /api/me/password  ボディ: { currentPassword, newPassword } */
    changeMyPassword: (req: Request, res: Response) =>
      respond(req, res, 'password', async () =>
        presentUserResult(await users.changeMyPassword(req.user!.id, req.body ?? {}), () => ({ status: 200, body: { ok: true } }), true),
      ),
  };
}
