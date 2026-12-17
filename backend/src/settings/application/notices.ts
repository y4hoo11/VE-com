// settings/application/notices.ts
// 申請のお知らせ（利用者ごと。SETTINGS-091・092・115）と、管理者の対応を待つ申請の件数（SETTINGS-077・097）。
// お知らせの中身（項目・前と後の値・だれが・理由）は申請から作る。画面（HTTP）と知らせ（Socket.IO）で同じ形を使う
import { waitsForAdmin } from '@ve-con/domain';
import type { Actor, ChangeRequests, Clock, SettingNoticeKind, SettingNoticeRecord, SettingNotices } from './ports';

/** お知らせを示す日数。これより前に作ったものは示さず、次にお知らせを作るときに消す（2026-12-08 に決めた） */
export const NOTICE_KEEP_DAYS = 30;
const DAY_MS = 86_400_000;
export const noticeCutoff = (now: Date): Date => new Date(now.getTime() - NOTICE_KEEP_DAYS * DAY_MS);

/** 画面に示すお知らせの中身 */
export interface SettingNoticeView {
  id: string;
  kind: SettingNoticeKind;
  requestId: string;
  settingKey: string;
  settingLabel: string;
  /** 前の値（申請したときの値） */
  before: string;
  /** 新しい値（不承認なら希望した値、変わったなら変えた値） */
  after: string;
  /** 不承認にした管理者・変えた人のユーザー名 */
  by: string;
  /** 不承認の理由（変わったお知らせは null） */
  comment: string | null;
  createdAt: Date;
}

export function noticeView(n: SettingNoticeRecord): SettingNoticeView {
  const r = n.request;
  const rejected = n.kind === 'REJECTED' ? [...r.reviews].reverse().find((v) => v.decision === 'REJECT') : undefined;
  return {
    id: n.id,
    kind: n.kind,
    requestId: r.id,
    settingKey: r.settingKey,
    settingLabel: r.settingLabel,
    before: r.currentValue,
    after: n.kind === 'APPLIED' ? (r.appliedValue ?? r.requestedValue) : r.requestedValue,
    by: n.kind === 'APPLIED' ? (r.appliedByName ?? '') : (rejected?.reviewerName ?? ''),
    comment: rejected?.comment ?? null,
    createdAt: n.createdAt,
  };
}

export function makeNoticeQueries(deps: { notices: SettingNotices; requests: ChangeRequests; clock: Clock }) {
  const { notices, requests, clock } = deps;
  return {
    /** 自分のまだ読んでいないお知らせ（30 日以内）。新しい順 */
    async unread(actor: Actor): Promise<SettingNoticeView[]> {
      return (await notices.listUnread(actor.id, noticeCutoff(clock.now()))).map(noticeView);
    },
    /** 自分のお知らせに読んだ印を付ける */
    markRead(actor: Actor, ids: readonly string[]): Promise<void> {
      return notices.markRead(actor.id, ids, clock.now());
    },
    /** 管理者の対応を待つ申請（審査を待つ承認待ちと、反映を待つ変更待ち）の件数。管理者でなければ 0 */
    async waitingCount(actor: Actor): Promise<number> {
      if (actor.role !== 'ADMIN') return 0;
      return (await requests.listOpen()).filter((r) => waitsForAdmin(r, actor.id)).length;
    },
  };
}

export type NoticeQueries = ReturnType<typeof makeNoticeQueries>;
