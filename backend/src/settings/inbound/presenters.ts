// settings/inbound/presenters.ts
// 設定と承認の HTTP の応答を作る出し方の関数。純粋な関数（docs/architecture.md の 11.3）。
// 出す項目は一つずつ選ぶ（前の changeRequestController.ts の toJson と同じ項目。回答の id は BigInt なので文字列にする）
import { approvalCount, approvalsNeeded } from '@ve-con/domain';
import type { ChangeRequestRecord, ChangeReviewRecord } from '../application/ports';
import type { ChangeRequestResult } from '../application/settingChanges';
import { settingsRefusalResponse, type SettingsOperation } from '../wording';

export function presentReview(v: ChangeReviewRecord) {
  return {
    id: v.id.toString(),
    requestId: v.requestId,
    userId: v.userId,
    reviewerName: v.reviewerName,
    decision: v.decision,
    comment: v.comment,
    createdAt: v.createdAt,
  };
}

export function presentChangeRequest(r: ChangeRequestRecord) {
  return {
    id: r.id,
    settingKey: r.settingKey,
    settingLabel: r.settingLabel,
    rank: r.rank,
    currentValue: r.currentValue,
    requestedValue: r.requestedValue,
    reason: r.reason,
    effect: r.effect,
    safetyRule: r.safetyRule,
    pledgedAt: r.pledgedAt,
    pledges: r.pledges,
    status: r.status,
    direct: r.direct,
    requestedByUserId: r.requestedByUserId,
    requestedByName: r.requestedByName,
    appliedValue: r.appliedValue,
    appliedByName: r.appliedByName,
    signature: r.signature,
    appliedAt: r.appliedAt,
    withdrawnAt: r.withdrawnAt,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
    reviews: r.reviews.map(presentReview),
    // 要る承認の数のうち、何人が承認したか（SETTINGS-090）
    approvals: approvalCount(r),
    approvalsNeeded: approvalsNeeded(r.rank),
  };
}

/** 申請の操作の結果 → 状態コードと本文 */
export function presentChangeRequestResult(op: SettingsOperation, result: ChangeRequestResult, okStatus: number): { status: number; body: unknown } {
  if (result.kind === 'refused') {
    const { status, error } = settingsRefusalResponse(op, result.refusal);
    return { status, body: { error } };
  }
  return { status: okStatus, body: presentChangeRequest(result.request) };
}

/** 送られた文字（前後の空白を取る。文字でなければ空） */
export const text = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
