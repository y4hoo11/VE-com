// settings/wording.ts
// 【仮置き】設定と承認の言葉の表。domain と application はコードで返し、ここで今までと同じ日本語の文にする（HTTP の応答）。
// frontend で文にする形へ移すのは、応答と DB の形が変わるので別の PR（docs/architecture.md の 11章・12.3。dispatch/wording.ts と同じ）
import { CHANGE_REQUEST_TEXT_MAX, type SettingValueRefusal } from '@ve-con/domain';
import type { SettingsRefusal, SettingsRefusalCode } from './application/settingChanges';

/** HTTP の操作（同じ理由でも、操作によって文が違うものがある） */
export type SettingsOperation = 'submit' | 'review' | 'withdraw' | 'apply' | 'direct';

/** 範囲の数を文にする（digits があればその桁数で。最高速度は 0.12〜0.50） */
const fmtNumber = (n: number, digits?: number) => (digits === undefined ? String(n) : n.toFixed(digits));

// 画面の側（frontend の shared/store/settingValue.ts）に同じ文を写してある。文を変えるときは、そちらも一緒に変える（SETTINGS-065）
export function settingValueMessage(r: SettingValueRefusal): string {
  switch (r.code) {
    case 'VALUE_EMPTY':
      return '希望する値を入力してください';
    case 'VALUE_TOO_LONG':
      return `内容が長すぎます（${r.max}文字まで）`;
    case 'INVALID_MAP_ID':
      return '地図の名前は英数字・「_」「-」で入力してください（例: warehouse_a）';
    case 'UNKNOWN_MAP':
      return `地図 ${r.mapId} はありません`;
    case 'INVALID_AUTO_DISPATCH':
      return '自動割り当ては ON か OFF です';
    case 'INVALID_KEEPOUT':
      return '立入禁止エリアは、地図の上の四角（x・y とも始まりが終わりより小さい範囲）で指定してください';
    case 'INVALID_OPERATING_HOURS':
      return '稼働時間帯は「終日」か、「08:00〜18:00」のような時刻の幅で入力してください';
    case 'SAME_OPERATING_HOURS':
      return '稼働時間帯の始まりと終わりは、違う時刻にしてください';
    case 'NOT_A_NUMBER':
      return `${r.label}は${r.int ? '整数' : '数値'}で入力してください`;
    case 'OUT_OF_RANGE':
      return `${r.label}は ${fmtNumber(r.min, r.digits)}〜${fmtNumber(r.max, r.digits)} の範囲で入力してください`;
    case 'BATTERY_ORDER':
      // 用語集の言葉で言う（SETTINGS-061・070）
      return '「割り当てない電池残量」は「バッテリー警告」より小さくしてください';
  }
}

const REFUSALS: Record<SettingsRefusalCode, { status: number; error: string }> = {
  UNKNOWN_ITEM: { status: 400, error: 'この項目は変更できません' },
  NOT_FOUND: { status: 404, error: '申請が見つかりません' },
  SAME_AS_CURRENT: { status: 400, error: '現在の値と同じです' },
  OPEN_REQUEST_EXISTS: { status: 409, error: 'この項目には処理中の申請があります。先に申請を処理してください' },
  // サインは自分のパスワード（SETTINGS-032・075）。401 にすると画面がログアウトと取り違えるので 400
  SIGNATURE_REQUIRED: { status: 400, error: 'パスワードを入力してください' },
  SIGNATURE_MISMATCH: { status: 400, error: 'パスワードが違います' },
  NEEDS_APPROVAL: { status: 403, error: 'L3 の項目は、管理者でも申請と2人の承認が必要です' },
  REASON_REQUIRED: { status: 400, error: '理由を入力してください' },
  EFFECT_REQUIRED: { status: 400, error: '変更による効果を入力してください' },
  SAFETY_RULE_REQUIRED: { status: 400, error: '安全に関するルール案を入力してください' },
  PLEDGE_REQUIRED: { status: 400, error: '誓約の3項目すべてに同意してください' },
  TEXT_TOO_LONG: { status: 400, error: `内容が長すぎます（${CHANGE_REQUEST_TEXT_MAX}文字まで）` },
  DECISION_REQUIRED: { status: 400, error: '承認か不承認かを指定してください' },
  REJECT_COMMENT_REQUIRED: { status: 400, error: '不承認の理由を入力してください' },
  NOT_PENDING: { status: 409, error: 'この申請は承認待ちではありません' },
  OWN_REQUEST: { status: 403, error: '自分の申請は承認・不承認できません' },
  ALREADY_REVIEWED: { status: 409, error: 'この申請にはすでに回答しています' },
  NOT_OWN_REQUEST: { status: 403, error: '自分の申請だけ取り下げられます' },
  NOT_APPROVED: { status: 409, error: '必要な承認が済んだ申請だけ変更できます' },
  ALREADY_APPLIED: { status: 409, error: 'この申請は変更済みです' },
  NOT_OPEN: { status: 409, error: '承認待ち・変更待ちの申請だけ取り下げられます' },
  NOT_APPROVER: { status: 403, error: 'この申請を承認した管理者だけが変更できます' },
};

/** 操作ごとに文が違うもの */
const BY_OPERATION: Partial<Record<SettingsOperation, Partial<Record<SettingsRefusalCode, string>>>> = {
  submit: {
    UNKNOWN_ITEM: 'この項目は申請できません',
    OPEN_REQUEST_EXISTS: 'この項目には、処理中の申請がすでにあります',
  },
};

/** 断ったときの HTTP の応答（状態コードと文） */
export function settingsRefusalResponse(op: SettingsOperation, refusal: SettingsRefusal): { status: number; error: string } {
  if (refusal.code === 'NOT_ENOUGH_APPROVERS') {
    return { status: 409, error: `承認できる管理者が足りないため、申請できません（この項目は、申請した人以外の管理者 ${refusal.needed} 人の承認が要ります）` };
  }
  if (refusal.code === 'INVALID_VALUE') {
    // 反映のときは、申請のあとに条件が変わったことを添えて 409（SETTINGS-070）
    if (op === 'apply') return { status: 409, error: `${settingValueMessage(refusal.refusal)}（申請のあとに条件が変わりました）` };
    return { status: 400, error: settingValueMessage(refusal.refusal) };
  }
  const base = REFUSALS[refusal.code];
  return { status: base.status, error: BY_OPERATION[op]?.[refusal.code] ?? base.error };
}

/** 直接の変更で、理由が空のときに記録する理由 */
export const DIRECT_CHANGE_DEFAULT_REASON = '管理者による直接の変更';

/** 想定外の失敗（500）の文と、開発者向けの記録の見出し */
export const SETTINGS_HTTP_FAILURES = {
  settings: { error: '設定の取得に失敗しました', log: '設定の取得エラー:' },
  list: { error: '申請の取得に失敗しました', log: '申請の取得エラー:' },
  open: { error: '処理中の申請の取得に失敗しました', log: '処理中の申請の取得エラー:' },
  submit: { error: '申請の送信に失敗しました', log: '申請の作成エラー:' },
  review: { error: '承認・不承認の処理に失敗しました', log: '承認の処理エラー:' },
  withdraw: { error: '申請の取り下げに失敗しました', log: '申請の取り下げエラー:' },
  apply: { error: '設定の変更に失敗しました', log: '設定の変更エラー:' },
  direct: { error: '設定の変更に失敗しました', log: '設定の直接変更エラー:' },
  notices: { error: 'お知らせの取得に失敗しました', log: 'お知らせの取得エラー:' },
  readNotices: { error: 'お知らせを既読にできませんでした', log: 'お知らせの既読エラー:' },
  waiting: { error: '対応を待つ申請の件数の取得に失敗しました', log: '対応を待つ申請の件数の取得エラー:' },
};
