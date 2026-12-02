// settings/approvals.ts
// 設定変更の申請・承認・取り下げ・反映・直接の変更のルール（backend の settings/changeRequestController.ts から、今のまま移した）。何にも依存しない。
//   申請 → すべての管理者に通知 → 承認（L1/L2 は1人、L3 は申請者以外の2人）→ 承認した管理者がサインして変更
//   管理者は L1・L2 なら申請なしで変更できる（その場合もサインし、direct = true で記録を残す）
// 理由はコードで返す（文と HTTP の状態コードは backend の settings/wording.ts）。
// 状態の名前は Prisma の enum と同じ文字列（backend の settings/outbound/statusTypes.test.ts で一致を確かめる）
import type { SettingItem } from './settingItems.js';

export const ChangeRequestStatus = {
  PENDING: 'PENDING', // 承認待ち
  APPROVED: 'APPROVED', // 必要な承認がそろい、変更待ち
  REJECTED: 'REJECTED', // 不承認
  WITHDRAWN: 'WITHDRAWN', // 申請者が取り下げた
  APPLIED: 'APPLIED', // 変更済み
} as const;
export type ChangeRequestStatus = (typeof ChangeRequestStatus)[keyof typeof ChangeRequestStatus];

export const ReviewDecision = { APPROVE: 'APPROVE', REJECT: 'REJECT' } as const;
export type ReviewDecision = (typeof ReviewDecision)[keyof typeof ReviewDecision];

/** 処理中の申請（これがある項目には、新しい申請も直接の変更もできない） */
export const OPEN_CHANGE_REQUEST_STATUSES: readonly ChangeRequestStatus[] = [ChangeRequestStatus.PENDING, ChangeRequestStatus.APPROVED];

/** 必要な承認の人数（申請者以外の管理者） */
export const approvalsNeeded = (rank: number): number => (rank >= 3 ? 2 : 1);

/** 申請の一覧：管理者はすべて（変更履歴を含む）、それ以外は自分の申請だけ */
export const seesAllChangeRequests = (role: string): boolean => role === 'ADMIN';

/** サインは「自分のユーザー名」をそのまま入力する簡易なもの */
export const isSignedBy = (signature: string, username: string): boolean => signature === username;

// ---- 申請 ----

export type SubmitRefusal = 'REASON_REQUIRED' | 'EFFECT_REQUIRED' | 'SAFETY_RULE_REQUIRED' | 'PLEDGE_REQUIRED';

/** 申請の中身がランクに合っているか（L2 以上は効果、L3 は安全のルール案と誓約が要る）。値のチェックは validation.ts */
export function decideSubmit(item: SettingItem, input: { reason: string; effect: string; safetyRule: string; pledged: boolean }): SubmitRefusal | null {
  if (!input.reason) return 'REASON_REQUIRED';
  if (item.rank >= 2 && !input.effect) return 'EFFECT_REQUIRED';
  if (item.rank === 3 && !input.safetyRule) return 'SAFETY_RULE_REQUIRED';
  if (item.rank === 3 && !input.pledged) return 'PLEDGE_REQUIRED';
  return null;
}

/** L3 の項目は誓約した日時を残す */
export const needsPledge = (item: SettingItem): boolean => item.rank === 3;

// ---- 承認・不承認 ----

export interface ReviewSummary {
  userId: string | null;
  decision: ReviewDecision;
}

export interface ChangeRequestSummary {
  status: ChangeRequestStatus;
  rank: number;
  requestedByUserId: string | null;
  reviews: readonly ReviewSummary[];
}

export type ReviewInputRefusal = 'DECISION_REQUIRED' | 'REJECT_COMMENT_REQUIRED';

/** 送られた承認・不承認を読む。不承認はコメント必須 */
export function readReviewDecision(decision: unknown, comment: string): { decision: ReviewDecision } | { refusal: ReviewInputRefusal } {
  const d = decision === 'APPROVE' ? ReviewDecision.APPROVE : decision === 'REJECT' ? ReviewDecision.REJECT : null;
  if (!d) return { refusal: 'DECISION_REQUIRED' };
  if (d === ReviewDecision.REJECT && !comment) return { refusal: 'REJECT_COMMENT_REQUIRED' };
  return { decision: d };
}

export type ReviewRefusal = 'NOT_PENDING' | 'OWN_REQUEST' | 'ALREADY_REVIEWED';

/** 承認・不承認したあとの申請の状態。1人でも不承認なら不承認、承認が必要な人数に届いたら承認済み */
export function decideReview(
  request: ChangeRequestSummary,
  reviewerId: string,
  decision: ReviewDecision,
): { refusal: ReviewRefusal } | { next: ChangeRequestStatus } {
  if (request.status !== ChangeRequestStatus.PENDING) return { refusal: 'NOT_PENDING' };
  if (request.requestedByUserId === reviewerId) return { refusal: 'OWN_REQUEST' };
  if (request.reviews.some((v) => v.userId === reviewerId)) return { refusal: 'ALREADY_REVIEWED' };
  if (decision === ReviewDecision.REJECT) return { next: ChangeRequestStatus.REJECTED };
  const approvals = request.reviews.filter((v) => v.decision === ReviewDecision.APPROVE).length + 1;
  return { next: approvals >= approvalsNeeded(request.rank) ? ChangeRequestStatus.APPROVED : ChangeRequestStatus.PENDING };
}

// ---- 取り下げ ----

export type WithdrawRefusal = 'NOT_OWN_REQUEST' | 'NOT_PENDING';

/** 取り下げられるのは、申請した本人が、承認待ちのときだけ */
export function decideWithdraw(request: ChangeRequestSummary, userId: string): WithdrawRefusal | null {
  if (request.requestedByUserId !== userId) return 'NOT_OWN_REQUEST';
  if (request.status !== ChangeRequestStatus.PENDING) return 'NOT_PENDING';
  return null;
}

// ---- 反映 ----

export type ApplyRefusal = 'NOT_APPROVED' | 'NOT_APPROVER';

/** 反映できるのは、承認がそろった申請を、承認した管理者が */
export function decideApply(request: ChangeRequestSummary, userId: string): ApplyRefusal | null {
  if (request.status !== ChangeRequestStatus.APPROVED) return 'NOT_APPROVED';
  if (!request.reviews.some((v) => v.userId === userId && v.decision === ReviewDecision.APPROVE)) return 'NOT_APPROVER';
  return null;
}

// ---- 直接の変更 ----

/** L3 の項目は、管理者でも申請と2人の承認が必要（直接は変えられない） */
export const canChangeDirectly = (item: SettingItem): boolean => item.rank < 3;
