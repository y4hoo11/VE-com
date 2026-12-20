// settings/approvals.ts
// 設定変更の申請・承認・取り下げ・反映・直接の変更のルール（backend の settings/changeRequestController.ts から、今のまま移した）。何にも依存しない。
//   申請 → すべての管理者に通知 → 承認（L1/L2 は1人、L3 は申請者以外の2人）→ 承認した管理者がサイン（自分のパスワード）を付けて変更
//   管理者は L1・L2 なら申請なしで変更できる（その場合もサインし、direct = true で記録を残す）
//   処理中（承認待ち・変更待ち）の申請は、申請者が取り下げ、申請者以外の管理者が不承認にして終わらせられる（SETTINGS-110・111）
// 理由はコードで返す（文と HTTP の状態コードは backend の settings/wording.ts）。
// 状態の名前は Prisma の enum と同じ文字列（backend の settings/outbound/statusTypes.test.ts で一致を確かめる）
import { keepoutRemoves } from './keepout.js';
import { SETTING_ITEMS, type SettingItem, type SettingKey, type SettingRank } from './settingItems.js';

/** 危険度だけを見る決まりに渡すもの（項目の表の1行か、changeRank で決めた危険度） */
type Ranked = Pick<SettingItem, 'rank'>;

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

/**
 * その変更の危険度。ふつうは項目の表の危険度。「立入禁止エリアの追加・削除」だけは中身で決め、
 * 足すだけなら L2、1つでも消す四角があれば（足すのと混ざっていても）L3（SETTINGS-113・114。2026-12-19 に決めた）。
 * 申請・直接の変更の決まり（効果・安全のルール案・誓約・承認の人数・直接変えられるか）は、この危険度で決める。端末も同じ関数を使う（SETTINGS-065）
 */
export function changeRank(key: SettingKey, current: string, requested: string): SettingRank {
  if (key === 'keepout') return keepoutRemoves(current, requested) ? 3 : 2;
  return SETTING_ITEMS[key].rank;
}

/** 必要な承認の人数（申請者以外の管理者） */
export const approvalsNeeded = (rank: number): number => (rank >= 3 ? 2 : 1);

/** 申請の一覧：管理者はすべて（変更履歴を含む）、それ以外は自分の申請だけ */
export const seesAllChangeRequests = (role: string): boolean => role === 'ADMIN';


/** 申請の理由・効果・安全のルール案、不承認の理由、承認に添える言葉、直接の変更の理由の長さの上限（前後の空白を除いて数える。SETTINGS-094・072・096） */
export const CHANGE_REQUEST_TEXT_MAX = 500;

/** 文が上限を超えているか（直接の変更の理由にも使う。SETTINGS-075） */
export const isTextTooLong = (s: string): boolean => s.length > CHANGE_REQUEST_TEXT_MAX;
const tooLong = isTextTooLong;

// ---- 申請 ----

/** L3 の申請で同意を求める誓約の3項目。同意した文を申請に残す（SETTINGS-071）。画面（frontend の shared/store/data.ts の CHANGE_PLEDGES）も同じ文を出す（frontend の pledges.test.ts で確かめる） */
export const CHANGE_REQUEST_PLEDGES = ['上記の安全ルールを守り、関係者に周知します。', '問題が起きたときは、直ちに報告し、元の値へ戻す申請をします。', '安全上限を超える運用は行いません。'] as const;

export type SubmitRefusal = 'REASON_REQUIRED' | 'EFFECT_REQUIRED' | 'SAFETY_RULE_REQUIRED' | 'PLEDGE_REQUIRED' | 'TEXT_TOO_LONG';

/**
 * 申請の中身が危険度に合っているか（危険度は changeRank で決めたもの。L2 以上は効果、L3 は安全のルール案と、誓約の3項目すべてへの同意が要る）。値のチェックは validation.ts。
 * pledges は、同意した誓約の文（画面が送ってくる）。文は前後の空白を取ってから渡す
 */
export function decideSubmit(item: Ranked, input: { reason: string; effect: string; safetyRule: string; pledges: readonly string[] }): SubmitRefusal | null {
  if (!input.reason) return 'REASON_REQUIRED';
  if (item.rank >= 2 && !input.effect) return 'EFFECT_REQUIRED';
  if (item.rank === 3 && !input.safetyRule) return 'SAFETY_RULE_REQUIRED';
  if (item.rank === 3 && !CHANGE_REQUEST_PLEDGES.every((p) => input.pledges.includes(p))) return 'PLEDGE_REQUIRED';
  if (tooLong(input.reason) || tooLong(input.effect) || tooLong(input.safetyRule)) return 'TEXT_TOO_LONG';
  return null;
}

/** L3 の項目は誓約した日時と、同意した誓約の文を残す */
export const needsPledge = (item: Ranked): boolean => item.rank === 3;

/**
 * 申請した人を除いた管理者の数で、要る承認がそろいうるか（SETTINGS-078・079）。だれも承認できない申請は作らない。
 * そろわなければ、要る承認の数
 */
export function lacksApprovers(rank: number, adminsOtherThanApplicant: number): number | null {
  const needed = approvalsNeeded(rank);
  return adminsOtherThanApplicant < needed ? needed : null;
}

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

export type ReviewInputRefusal = 'DECISION_REQUIRED' | 'REJECT_COMMENT_REQUIRED' | 'TEXT_TOO_LONG';

/** 送られた承認・不承認を読む。不承認はコメント必須。コメントは承認でも不承認でも 500 文字まで（前後の空白を取ってから渡す） */
export function readReviewDecision(decision: unknown, comment: string): { decision: ReviewDecision } | { refusal: ReviewInputRefusal } {
  const d = decision === 'APPROVE' ? ReviewDecision.APPROVE : decision === 'REJECT' ? ReviewDecision.REJECT : null;
  if (!d) return { refusal: 'DECISION_REQUIRED' };
  if (d === ReviewDecision.REJECT && !comment) return { refusal: 'REJECT_COMMENT_REQUIRED' };
  if (tooLong(comment)) return { refusal: 'TEXT_TOO_LONG' };
  return { decision: d };
}

export type ReviewRefusal = 'NOT_PENDING' | 'OWN_REQUEST' | 'ALREADY_REVIEWED';

/**
 * 承認・不承認したあとの申請の状態。1人でも不承認なら不承認、承認が必要な人数に届いたら承認済み（変更待ち）。
 * 変更待ちの申請は、承認はできないが、申請者以外の管理者なら（承認した人も）不承認にできる（SETTINGS-014・111）
 */
export function decideReview(
  request: ChangeRequestSummary,
  reviewerId: string,
  decision: ReviewDecision,
): { refusal: ReviewRefusal } | { next: ChangeRequestStatus } {
  if (request.status === ChangeRequestStatus.APPROVED && decision === ReviewDecision.REJECT) {
    if (request.requestedByUserId === reviewerId) return { refusal: 'OWN_REQUEST' };
    return { next: ChangeRequestStatus.REJECTED };
  }
  if (request.status !== ChangeRequestStatus.PENDING) return { refusal: 'NOT_PENDING' };
  if (request.requestedByUserId === reviewerId) return { refusal: 'OWN_REQUEST' };
  if (request.reviews.some((v) => v.userId === reviewerId)) return { refusal: 'ALREADY_REVIEWED' };
  if (decision === ReviewDecision.REJECT) return { next: ChangeRequestStatus.REJECTED };
  const approvals = request.reviews.filter((v) => v.decision === ReviewDecision.APPROVE).length + 1;
  return { next: approvals >= approvalsNeeded(request.rank) ? ChangeRequestStatus.APPROVED : ChangeRequestStatus.PENDING };
}

// ---- 取り下げ ----

export type WithdrawRefusal = 'NOT_OWN_REQUEST' | 'NOT_OPEN';

/** 取り下げられるのは、申請した本人が、処理中（承認待ち・変更待ち）のときだけ（SETTINGS-020〜022・110） */
export function decideWithdraw(request: ChangeRequestSummary, userId: string): WithdrawRefusal | null {
  if (request.requestedByUserId !== userId) return 'NOT_OWN_REQUEST';
  if (!OPEN_CHANGE_REQUEST_STATUSES.includes(request.status)) return 'NOT_OPEN';
  return null;
}

// ---- 反映 ----

export type ApplyRefusal = 'NOT_APPROVED' | 'ALREADY_APPLIED' | 'NOT_APPROVER';

/** 反映できるのは、承認がそろった申請を、承認した管理者が。変更済みの申請は、ほかと分けて断る（SETTINGS-031・073） */
export function decideApply(request: ChangeRequestSummary, userId: string): ApplyRefusal | null {
  if (request.status === ChangeRequestStatus.APPLIED) return 'ALREADY_APPLIED';
  if (request.status !== ChangeRequestStatus.APPROVED) return 'NOT_APPROVED';
  if (!request.reviews.some((v) => v.userId === userId && v.decision === ReviewDecision.APPROVE)) return 'NOT_APPROVER';
  return null;
}

// ---- 直接の変更 ----

/** L3 の項目は、管理者でも申請と2人の承認が必要（直接は変えられない） */
export const canChangeDirectly = (item: Ranked): boolean => item.rank < 3;

// ---- 対応を待つ申請（SETTINGS-077・097） ----

/**
 * その管理者の対応を待っている申請か。承認待ちで、自分の申請でなく、まだ回答していないもの（審査を待つ）と、
 * 変更待ちで、自分が承認したもの（反映を待つ）。自分の申請かどうかは、名前ではなく利用者で決める（名前は変えられるため）
 */
export function waitsForAdmin(request: ChangeRequestSummary, userId: string): boolean {
  if (request.status === ChangeRequestStatus.PENDING) {
    return request.requestedByUserId !== userId && !request.reviews.some((v) => v.userId === userId);
  }
  if (request.status === ChangeRequestStatus.APPROVED) {
    return request.reviews.some((v) => v.userId === userId && v.decision === ReviewDecision.APPROVE);
  }
  return false;
}

// ---- 申請の一覧（SETTINGS-090・102） ----

/** 承認した管理者の数（不承認の回答は数えない）。要る数は approvalsNeeded（SETTINGS-090） */
export const approvalCount = (request: Pick<ChangeRequestSummary, 'reviews'>): number => request.reviews.filter((v) => v.decision === ReviewDecision.APPROVE).length;

/** 処理中（承認待ち・変更待ち）の申請か */
export const isOpenChangeRequest = (status: ChangeRequestStatus): boolean => OPEN_CHANGE_REQUEST_STATUSES.includes(status);

/**
 * 申請の一覧の並び（SETTINGS-074・102。2026-12-04 に決めた）。
 * 処理中の申請を先に、申請した日時の古い順（待っている時間が長い順）。そのあとに、終わった申請と直接の変更の記録を、申請した日時の新しい順
 */
export function orderChangeRequests<T extends { status: ChangeRequestStatus; createdAt: Date | string }>(list: readonly T[]): T[] {
  const at = (r: T): number => new Date(r.createdAt).getTime();
  const open = list.filter((r) => isOpenChangeRequest(r.status)).sort((a, b) => at(a) - at(b));
  const done = list.filter((r) => !isOpenChangeRequest(r.status)).sort((a, b) => at(b) - at(a));
  return [...open, ...done];
}
