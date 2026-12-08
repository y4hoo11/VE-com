// settings/application/ports.ts
// 設定と承認の application が外を呼ぶ口（ポート）。実装は settings/outbound/、組み立ては main/settings.ts（docs/architecture.md の 11・12章）。
// application は Prisma・Express・socket.io を import しない。
// ロック（ほぼ同時の操作。SETTINGS-080・081・087〜089・101・112）：申請・承認・不承認・取り下げ・反映・直接の変更は、
//   UnitOfWork の中でロックを取ってから、読み直して確かめ、書く。あとから来た操作は、先の操作が終わるのを待ち、その結果を読んで判断する。
//   ロックを取る順番は、いつも 項目 → 申請（デッドロックを避けるため。shared/application/unitOfWork.ts）
import type { ChangeRequestStatus, ReviewDecision, SettingKey, StoredSettings } from '@ve-con/domain';
import type { UnitOfWork } from '../../shared/application/unitOfWork';

export type { Clock } from '../../shared/application/clock';

/** 保存されている設定の値を読む口（system_settings） */
export interface SettingsStore {
  /** 申請できる全項目のうち、保存されているもの */
  readStored(): Promise<StoredSettings>;
}

/** 申請への回答（承認・不承認）。画面に返す項目 */
export interface ChangeReviewRecord {
  id: bigint;
  requestId: string;
  userId: string | null;
  reviewerName: string;
  decision: ReviewDecision;
  comment: string | null;
  createdAt: Date;
}

/** 設定変更の申請（回答を古い順に付ける）。画面に返す項目 */
export interface ChangeRequestRecord {
  id: string;
  settingKey: string;
  settingLabel: string;
  rank: number;
  currentValue: string;
  requestedValue: string;
  reason: string;
  effect: string | null;
  safetyRule: string | null;
  pledgedAt: Date | null;
  /** L3 で同意した誓約の文（L1・L2 と、文を残す前の申請は空） */
  pledges: string[];
  status: ChangeRequestStatus;
  direct: boolean;
  requestedByUserId: string | null;
  requestedByName: string;
  appliedValue: string | null;
  appliedByName: string | null;
  signature: string | null;
  appliedAt: Date | null;
  /** 申請者が取り下げた日時（取り下げていなければ null） */
  withdrawnAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  reviews: ChangeReviewRecord[];
}

/** 新しく作る申請（直接の変更は、反映済みの記録として作る） */
export interface NewChangeRequest {
  settingKey: SettingKey;
  settingLabel: string;
  rank: number;
  currentValue: string;
  requestedValue: string;
  reason: string;
  effect: string | null;
  safetyRule: string | null;
  pledgedAt: Date | null;
  pledges: string[];
  requestedByUserId: string;
  requestedByName: string;
  applied?: { direct: true; appliedValue: string; appliedByName: string; signature: string; appliedAt: Date };
}

/** 申請を読む口（トランザクションの外。書くのは SettingsRepositories） */
export interface ChangeRequests {
  /** 新しい順に最大 limit 件。requestedBy を渡すと、その人の申請だけ */
  list(filter: { requestedBy?: string; limit: number }): Promise<ChangeRequestRecord[]>;
  find(id: string): Promise<ChangeRequestRecord | null>;
}

/** サイン（自分のパスワードを入れ直すこと）を確かめる口（利用者のパスワードは認証が持つ） */
export interface Signatures {
  /** その利用者のパスワードと合うか */
  matches(userId: string, password: string): Promise<boolean>;
}

/** 申請を審査できる人を数える口（利用者の表を読む） */
export interface Approvers {
  /** その人を除いた管理者の数 */
  countAdminsExcept(userId: string): Promise<number>;
}

/** 設定と申請を書き換えるトランザクションの中で使う口（読むのも、ロックのあとはこの口から） */
export interface SettingsRepositories extends SettingsStore {
  /**
   * 項目をロックする（トランザクションが終わるまで、同じ項目の申請・直接の変更・反映は待つ）。
   * 電池の2つ（battWarn・battMin）は、互いの値で決まりを確かめるので、同じロックにする
   */
  lockSetting(key: SettingKey): Promise<void>;
  /** 申請の行をロックしてから読む（トランザクションが終わるまで、その申請へのほかの操作は待つ）。無ければ null */
  lockRequest(id: string): Promise<ChangeRequestRecord | null>;
  /** その項目に処理中（承認待ち・承認済み）の申請があるか */
  hasOpen(key: SettingKey): Promise<boolean>;
  /** 回答を足し、申請の状態を変える */
  addReview(id: string, review: { userId: string; reviewerName: string; decision: ReviewDecision; comment: string | null }, status: ChangeRequestStatus): Promise<void>;
  /** 取り下げる（取り下げた日時を残す） */
  withdraw(id: string, at: Date): Promise<void>;
  /** 設定の値を書く（無ければ作る） */
  writeSetting(key: SettingKey, value: string, userId: string): Promise<void>;
  /** 申請を反映済みにする */
  markApplied(id: string, applied: { appliedValue: string; appliedByName: string; signature: string; appliedAt: Date }): Promise<void>;
  createChangeRequest(data: NewChangeRequest): Promise<ChangeRequestRecord>;
}

export type SettingsUnitOfWork = UnitOfWork<SettingsRepositories>;

/** 操作した利用者（入口が認証から受け取ったもの） */
export interface Actor {
  id: string;
  username: string;
  role: string;
}
