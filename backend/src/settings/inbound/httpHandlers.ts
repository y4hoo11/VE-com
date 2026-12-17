// settings/inbound/httpHandlers.ts
// 設定と承認の HTTP の入口（GET /api/settings、POST /api/settings/direct、GET/POST /api/change-requests、GET /api/change-requests/open、
// POST /api/change-requests/:id/review・withdraw・apply、GET /api/change-requests/waiting-count、GET /api/notices、POST /api/notices/read）。前は settings/changeRequestController.ts。
// 受け取る → ユースケースを呼ぶ → 出し方の関数で応答を作る。判断は持たない。
// 役割（だれがどの操作を呼べるか）は main/routes.ts のルートで確かめる（docs/architecture.md の 10章。ここに来た時点で req.user がある）
import type { Request, Response } from 'express';
import type { Actor } from '../application/ports';
import type { SettingsQueries } from '../application/settingsQueries';
import type { NoticeQueries } from '../application/notices';
import type { makeSubmitChangeRequest } from '../application/submitChangeRequest';
import type { makeReviewChangeRequest } from '../application/reviewChangeRequest';
import type { makeWithdrawChangeRequest } from '../application/withdrawChangeRequest';
import type { makeApplyChangeRequest } from '../application/applyChangeRequest';
import type { makeChangeSettingDirectly } from '../application/changeSettingDirectly';
import type { ChangeRequestResult } from '../application/settingChanges';
import { DIRECT_CHANGE_DEFAULT_REASON, SETTINGS_HTTP_FAILURES as F, type SettingsOperation } from '../wording';
import { presentChangeRequest, presentChangeRequestResult, text } from './presenters';
import { log } from '../log';
import { httpFailure } from '../../shared/outbound/logEntries';

const actorOf = (req: Request): Actor => req.user!;

/** サインのパスワードは、ログインと同じく前後の空白も含めてそのまま読む（文字なら） */
const password = (v: unknown): string => (typeof v === 'string' ? v : '');

export function makeSettingsHttpHandlers(deps: {
  queries: SettingsQueries;
  notices: NoticeQueries;
  submit: ReturnType<typeof makeSubmitChangeRequest>;
  review: ReturnType<typeof makeReviewChangeRequest>;
  withdraw: ReturnType<typeof makeWithdrawChangeRequest>;
  apply: ReturnType<typeof makeApplyChangeRequest>;
  direct: ReturnType<typeof makeChangeSettingDirectly>;
}) {
  const { queries } = deps;

  /** ユースケースを呼んで応答する。想定外の失敗は 500（文は操作ごと） */
  const respond = async (req: Request, res: Response, op: SettingsOperation, okStatus: number, run: () => Promise<ChangeRequestResult>) => {
    try {
      const { status, body } = presentChangeRequestResult(op, await run(), okStatus);
      res.status(status).json(body);
    } catch (e) {
      log.error(httpFailure(F[op].log, e, req));
      res.status(500).json({ error: F[op].error });
    }
  };

  return {
    /** GET /api/settings — 運行の設定と、申請できる全項目の今の値 */
    getSettings: async (req: Request, res: Response) => {
      try {
        const { ops, values, changes } = await queries.current();
        res.json({ ops, values, changes });
      } catch (e) {
        log.error(httpFailure(F.settings.log, e, req));
        res.status(500).json({ error: F.settings.error });
      }
    },

    /** GET /api/change-requests/open — 処理中の申請の要約（全員。だれの申請でも。SETTINGS-082） */
    open: async (req: Request, res: Response) => {
      try {
        res.json(await queries.openSummaries());
      } catch (e) {
        log.error(httpFailure(F.open.log, e, req));
        res.status(500).json({ error: F.open.error });
      }
    },

    /** GET /api/change-requests — 管理者はすべて（変更履歴を含む）、それ以外は自分の申請だけ。処理中を古い順に先に、ほかは新しい順に200件まで */
    list: async (req: Request, res: Response) => {
      try {
        res.json((await queries.listChangeRequests(actorOf(req))).map(presentChangeRequest));
      } catch (e) {
        log.error(httpFailure(F.list.log, e, req));
        res.status(500).json({ error: F.list.error });
      }
    },

    /** GET /api/change-requests/waiting-count — 自分（管理者）の対応を待つ申請の件数 { count }（管理者でなければ 0。SETTINGS-077・097） */
    waitingCount: async (req: Request, res: Response) => {
      try {
        res.json({ count: await deps.notices.waitingCount(actorOf(req)) });
      } catch (e) {
        log.error(httpFailure(F.waiting.log, e, req));
        res.status(500).json({ error: F.waiting.error });
      }
    },

    /** GET /api/notices — 自分のまだ読んでいない申請のお知らせ（30 日以内。新しい順。SETTINGS-091・092・115） */
    notices: async (req: Request, res: Response) => {
      try {
        res.json(await deps.notices.unread(actorOf(req)));
      } catch (e) {
        log.error(httpFailure(F.notices.log, e, req));
        res.status(500).json({ error: F.notices.error });
      }
    },

    /** POST /api/notices/read — ボディ: { ids }（読んだお知らせの id の配列。ほかの人のお知らせは無視する） */
    readNotices: async (req: Request, res: Response) => {
      try {
        const ids = Array.isArray(req.body?.ids) ? req.body.ids.filter((v: unknown): v is string => typeof v === 'string') : [];
        await deps.notices.markRead(actorOf(req), ids);
        res.status(204).end();
      } catch (e) {
        log.error(httpFailure(F.readNotices.log, e, req));
        res.status(500).json({ error: F.readNotices.error });
      }
    },

    /** POST /api/change-requests — ボディ: { key, value, reason, effect?, safetyRule?, pledges?（同意した誓約の文の配列） } */
    submit: (req: Request, res: Response) =>
      respond(req, res, 'submit', 201, () =>
        deps.submit(actorOf(req), {
          key: text(req.body?.key),
          value: text(req.body?.value),
          reason: text(req.body?.reason),
          effect: text(req.body?.effect),
          safetyRule: text(req.body?.safetyRule),
          pledges: Array.isArray(req.body?.pledges) ? req.body.pledges.map(text) : [],
        }),
      ),

    /** POST /api/change-requests/:id/review — ボディ: { decision: 'APPROVE' | 'REJECT', comment? } */
    review: (req: Request, res: Response) =>
      respond(req, res, 'review', 200, () => deps.review(actorOf(req), String(req.params.id), { decision: req.body?.decision, comment: text(req.body?.comment) })),

    /** POST /api/change-requests/:id/withdraw（申請した本人。承認待ち・変更待ちのときだけ） */
    withdraw: (req: Request, res: Response) => respond(req, res, 'withdraw', 200, () => deps.withdraw(actorOf(req), String(req.params.id))),

    /** POST /api/change-requests/:id/apply — ボディ: { signature }（サイン＝自分のパスワード） */
    apply: (req: Request, res: Response) => respond(req, res, 'apply', 200, () => deps.apply(actorOf(req), String(req.params.id), { signature: password(req.body?.signature) })),

    /** POST /api/settings/direct — ボディ: { key, value, reason?, signature }（サイン＝自分のパスワード） */
    direct: (req: Request, res: Response) =>
      respond(req, res, 'direct', 201, () =>
        deps.direct(actorOf(req), {
          key: text(req.body?.key),
          value: text(req.body?.value),
          reason: text(req.body?.reason) || DIRECT_CHANGE_DEFAULT_REASON,
          signature: password(req.body?.signature),
        }),
      ),
  };
}
