// settings の単体テスト（設定項目・値のチェック・承認の数と申請のルール）。シナリオ（spec/settings/）はまだ無いので ID は付けない
import { describe, expect, test } from 'vitest';
import {
  activeMapId,
  autoDispatchEnabled,
  drivingLimits,
  isSettingKey,
  loginHours,
  opsSettings,
  settingValues,
  SETTING_ITEMS,
} from './settingItems.js';
import { checkBatteryOrder, checkSettingValue } from './validation.js';
import { isWithinOperatingHours, operatingHoursOf, parseOperatingHours, type OperatingHours } from './operatingHours.js';
import {
  approvalCount,
  approvalsNeeded,
  canChangeDirectly,
  CHANGE_REQUEST_PLEDGES,
  CHANGE_REQUEST_TEXT_MAX,
  lacksApprovers,
  orderChangeRequests,
  decideApply,
  decideReview,
  decideSubmit,
  decideWithdraw,
  readReviewDecision,
  seesAllChangeRequests,
  waitsForAdmin,
  type ChangeRequestSummary,
} from './approvals.js';

describe('設定項目と今の値', () => {
  test('保存されていない項目は既定値', () => {
    const v = settingValues({ battWarn: '40' });
    expect(v.battWarn).toBe('40');
    expect(v.battMin).toBe('20');
    expect(v.map).toBe('demo_map');
    expect(v.autoDispatch).toBe('OFF');
  });
  test('運行の設定は数で読み、数でなければ既定値（空は 0）', () => {
    expect(opsSettings({})).toEqual({ battWarn: 30, battMin: 20 });
    expect(opsSettings({ battWarn: 'abc', battMin: '' })).toEqual({ battWarn: 30, battMin: 0 });
  });
  test('使う地図は空なら既定の地図、自動割り当ては ON のときだけ', () => {
    expect(activeMapId({ map: '' })).toBe('demo_map');
    expect(activeMapId({ map: 'warehouse_a' })).toBe('warehouse_a');
    expect(autoDispatchEnabled({})).toBe(false);
    expect(autoDispatchEnabled({ autoDispatch: 'ON' })).toBe(true);
  });
  test('全車両に送る走行の設定（最高速度・障害物の距離）は数で読み、保存されていない・数でない・範囲の外は既定値', () => {
    expect(drivingLimits({})).toEqual({ maxSpeed: 0.4, obstacleDistance: 0.45 });
    expect(drivingLimits({ maxSpeed: '0.30', obstacle: '0.60' })).toEqual({ maxSpeed: 0.3, obstacleDistance: 0.6 });
    expect(drivingLimits({ maxSpeed: '0.12', obstacle: '2' })).toEqual({ maxSpeed: 0.12, obstacleDistance: 2 });
    expect(drivingLimits({ maxSpeed: '0.51', obstacle: '0.1' })).toEqual({ maxSpeed: 0.4, obstacleDistance: 0.45 });
    expect(drivingLimits({ maxSpeed: '速い', obstacle: '' })).toEqual({ maxSpeed: 0.4, obstacleDistance: 0.45 });
  });
  test('ログインが有効な時間は整数の時間で読み、保存されていない・範囲に合わない値は既定の 12 時間', () => {
    expect(loginHours({})).toBe(12);
    expect(loginHours({ loginHours: '1' })).toBe(1);
    expect(loginHours({ loginHours: '72' })).toBe(72);
    expect(loginHours({ loginHours: '0' })).toBe(12);
    expect(loginHours({ loginHours: '73' })).toBe(12);
    expect(loginHours({ loginHours: '1.5' })).toBe(12);
    expect(loginHours({ loginHours: 'abc' })).toBe(12);
  });
  test('項目の並びは画面に示す順で、登録地点は項目に無い（SETTINGS-062）', () => {
    expect(Object.keys(SETTING_ITEMS)).toEqual(['logRetention', 'loginHours', 'battWarn', 'battMin', 'hours', 'maxSpeed', 'obstacle', 'keepout', 'map', 'autoDispatch']);
    expect(isSettingKey('waypoints')).toBe(false);
  });
  test('項目の一覧にないキー（Object の組み込みの名前も）は受け付けない', () => {
    expect(isSettingKey('battWarn')).toBe(true);
    expect(isSettingKey('toString')).toBe(false);
    expect(isSettingKey('')).toBe(false);
  });
});

describe('値のチェック', () => {
  test('空・長すぎ・地図の名前・ON/OFF', () => {
    expect(checkSettingValue('keepout', '')).toEqual({ ok: false, refusal: { code: 'VALUE_EMPTY' } });
    expect(checkSettingValue('keepout', 'x'.repeat(501))).toEqual({ ok: false, refusal: { code: 'VALUE_TOO_LONG', max: 500 } });
    expect(checkSettingValue('keepout', 'x'.repeat(500))).toEqual({ ok: true });
    expect(checkSettingValue('map', 'a b')).toEqual({ ok: false, refusal: { code: 'INVALID_MAP_ID' } });
    expect(checkSettingValue('autoDispatch', 'on')).toEqual({ ok: false, refusal: { code: 'INVALID_AUTO_DISPATCH' } });
  });
  test('数の項目：整数・範囲', () => {
    expect(checkSettingValue('logRetention', '30.5')).toEqual({ ok: false, refusal: { code: 'NOT_A_NUMBER', label: SETTING_ITEMS.logRetention.label, int: true } });
    expect(checkSettingValue('maxSpeed', 'abc')).toEqual({ ok: false, refusal: { code: 'NOT_A_NUMBER', label: SETTING_ITEMS.maxSpeed.label, int: false } });
    expect(checkSettingValue('maxSpeed', '0.51')).toEqual({ ok: false, refusal: { code: 'OUT_OF_RANGE', label: SETTING_ITEMS.maxSpeed.label, min: 0.12, max: 0.5, digits: 2 } });
    expect(checkSettingValue('maxSpeed', '0.11')).toEqual({ ok: false, refusal: { code: 'OUT_OF_RANGE', label: SETTING_ITEMS.maxSpeed.label, min: 0.12, max: 0.5, digits: 2 } });
    expect(checkSettingValue('maxSpeed', '0.50')).toEqual({ ok: true });
    expect(checkSettingValue('maxSpeed', '0.12')).toEqual({ ok: true });
  });
  test('電池の2つは、今の設定と比べる（割り当てない電池残量 < バッテリー警告）', () => {
    expect(checkSettingValue('battMin', '25')).toEqual({ ok: 'NEEDS_OPS', key: 'battMin', value: 25 });
    expect(checkBatteryOrder('battMin', 30, { battWarn: 30, battMin: 20 })).toEqual({ code: 'BATTERY_ORDER' });
    expect(checkBatteryOrder('battMin', 29, { battWarn: 30, battMin: 20 })).toBeNull();
    expect(checkBatteryOrder('battWarn', 20, { battWarn: 30, battMin: 20 })).toEqual({ code: 'BATTERY_ORDER' });
  });
});

const request = (over: Partial<ChangeRequestSummary> = {}): ChangeRequestSummary => ({ status: 'PENDING', rank: 2, requestedByUserId: 'u1', reviews: [], ...over });

describe('承認のルール', () => {
  test('L3 は2人、L1・L2 は1人。直接変えられるのは L2 まで', () => {
    expect([1, 2, 3].map(approvalsNeeded)).toEqual([1, 1, 2]);
    expect(canChangeDirectly(SETTING_ITEMS.battWarn)).toBe(true);
    expect(canChangeDirectly(SETTING_ITEMS.maxSpeed)).toBe(false);
  });
  test('申請の一覧を全部見られるのは管理者だけ', () => {
    expect(seesAllChangeRequests('ADMIN')).toBe(true);
    expect(seesAllChangeRequests('OPERATOR')).toBe(false);
  });
  test('申請の中身はランクに合わせる', () => {
    const base = { reason: 'r', effect: 'e', safetyRule: 's', pledges: [...CHANGE_REQUEST_PLEDGES] };
    expect(decideSubmit(SETTING_ITEMS.logRetention, { ...base, effect: '' })).toBeNull();
    expect(decideSubmit(SETTING_ITEMS.battWarn, { ...base, reason: '' })).toBe('REASON_REQUIRED');
    expect(decideSubmit(SETTING_ITEMS.battWarn, { ...base, effect: '' })).toBe('EFFECT_REQUIRED');
    expect(decideSubmit(SETTING_ITEMS.maxSpeed, { ...base, safetyRule: '' })).toBe('SAFETY_RULE_REQUIRED');
    expect(decideSubmit(SETTING_ITEMS.maxSpeed, { ...base, pledges: CHANGE_REQUEST_PLEDGES.slice(0, 2) })).toBe('PLEDGE_REQUIRED');
    expect(decideSubmit(SETTING_ITEMS.maxSpeed, { ...base, pledges: [] })).toBe('PLEDGE_REQUIRED');
    expect(decideSubmit(SETTING_ITEMS.maxSpeed, base)).toBeNull();
  });
  test('申請の理由・効果・安全のルール案は 500 文字まで', () => {
    const base = { reason: 'r', effect: 'e', safetyRule: 's', pledges: [...CHANGE_REQUEST_PLEDGES] };
    const max = 'あ'.repeat(CHANGE_REQUEST_TEXT_MAX);
    expect(decideSubmit(SETTING_ITEMS.maxSpeed, { ...base, reason: max, effect: max, safetyRule: max })).toBeNull();
    for (const f of ['reason', 'effect', 'safetyRule'] as const) {
      expect(decideSubmit(SETTING_ITEMS.maxSpeed, { ...base, [f]: max + 'あ' })).toBe('TEXT_TOO_LONG');
    }
  });
  test('申請した人を除いた管理者が、要る承認の数より少なければ、要る数を返す', () => {
    expect(lacksApprovers(3, 1)).toBe(2);
    expect(lacksApprovers(3, 2)).toBeNull();
    expect(lacksApprovers(1, 0)).toBe(1);
    expect(lacksApprovers(2, 1)).toBeNull();
  });
  test('承認・不承認の読み方（不承認はコメント必須）', () => {
    expect(readReviewDecision('X', '')).toEqual({ refusal: 'DECISION_REQUIRED' });
    expect(readReviewDecision('REJECT', '')).toEqual({ refusal: 'REJECT_COMMENT_REQUIRED' });
    expect(readReviewDecision('APPROVE', '')).toEqual({ decision: 'APPROVE' });
    expect(readReviewDecision('APPROVE', 'あ'.repeat(501))).toEqual({ refusal: 'TEXT_TOO_LONG' });
    expect(readReviewDecision('REJECT', 'あ'.repeat(501))).toEqual({ refusal: 'TEXT_TOO_LONG' });
    expect(readReviewDecision('REJECT', 'あ'.repeat(500))).toEqual({ decision: 'REJECT' });
  });
  test('承認：本人は不可・二重は不可・人数がそろうと承認済み・1人でも不承認なら不承認', () => {
    expect(decideReview(request({ status: 'APPROVED' }), 'u2', 'APPROVE')).toEqual({ refusal: 'NOT_PENDING' });
    expect(decideReview(request(), 'u1', 'APPROVE')).toEqual({ refusal: 'OWN_REQUEST' });
    expect(decideReview(request({ reviews: [{ userId: 'u2', decision: 'APPROVE' }] }), 'u2', 'APPROVE')).toEqual({ refusal: 'ALREADY_REVIEWED' });
    expect(decideReview(request(), 'u2', 'APPROVE')).toEqual({ next: 'APPROVED' });
    expect(decideReview(request({ rank: 3 }), 'u2', 'APPROVE')).toEqual({ next: 'PENDING' });
    expect(decideReview(request({ rank: 3, reviews: [{ userId: 'u2', decision: 'APPROVE' }] }), 'u3', 'APPROVE')).toEqual({ next: 'APPROVED' });
    expect(decideReview(request(), 'u2', 'REJECT')).toEqual({ next: 'REJECTED' });
  });
  test('変更待ちの申請は、承認はできないが、申請者以外の管理者なら承認した人も不承認にできる（SETTINGS-111）', () => {
    const approved = request({ status: 'APPROVED', reviews: [{ userId: 'u2', decision: 'APPROVE' }] });
    expect(decideReview(approved, 'u2', 'REJECT')).toEqual({ next: 'REJECTED' });
    expect(decideReview(approved, 'u3', 'REJECT')).toEqual({ next: 'REJECTED' });
    expect(decideReview(approved, 'u1', 'REJECT')).toEqual({ refusal: 'OWN_REQUEST' });
    expect(decideReview(approved, 'u3', 'APPROVE')).toEqual({ refusal: 'NOT_PENDING' });
    for (const status of ['REJECTED', 'WITHDRAWN', 'APPLIED'] as const) expect(decideReview(request({ status }), 'u2', 'REJECT')).toEqual({ refusal: 'NOT_PENDING' });
  });
  test('取り下げは本人が処理中（承認待ち・変更待ち）のときだけ、反映は承認した管理者が変更待ちのときだけ（変更済みは分けて断る）', () => {
    expect(decideWithdraw(request(), 'u2')).toBe('NOT_OWN_REQUEST');
    expect(decideWithdraw(request({ status: 'APPROVED' }), 'u1')).toBeNull();
    for (const status of ['REJECTED', 'WITHDRAWN', 'APPLIED'] as const) expect(decideWithdraw(request({ status }), 'u1')).toBe('NOT_OPEN');
    expect(decideWithdraw(request(), 'u1')).toBeNull();
    const approved = request({ status: 'APPROVED', reviews: [{ userId: 'u2', decision: 'APPROVE' }] });
    expect(decideApply({ ...approved, status: 'APPLIED' }, 'u2')).toBe('ALREADY_APPLIED');
    expect(decideApply({ ...approved, status: 'WITHDRAWN' }, 'u2')).toBe('NOT_APPROVED');
    expect(decideApply(request(), 'u2')).toBe('NOT_APPROVED');
    expect(decideApply(approved, 'u3')).toBe('NOT_APPROVER');
    expect(decideApply(approved, 'u2')).toBeNull();
  });
});

describe('対応を待つ申請', () => {
  test('承認待ちは、自分の申請でなく、まだ回答していないとき。変更待ちは、自分が承認したとき。終わった申請は待たない', () => {
    expect(waitsForAdmin(request(), 'u2')).toBe(true);
    expect(waitsForAdmin(request(), 'u1')).toBe(false);
    expect(waitsForAdmin(request({ rank: 3, reviews: [{ userId: 'u2', decision: 'APPROVE' }] }), 'u2')).toBe(false);
    expect(waitsForAdmin(request({ rank: 3, reviews: [{ userId: 'u2', decision: 'APPROVE' }] }), 'u3')).toBe(true);
    const approved = request({ status: 'APPROVED', reviews: [{ userId: 'u2', decision: 'APPROVE' }] });
    expect(waitsForAdmin(approved, 'u2')).toBe(true);
    expect(waitsForAdmin(approved, 'u3')).toBe(false);
    expect(waitsForAdmin(request({ status: 'REJECTED' }), 'u2')).toBe(false);
  });
});

describe('申請の一覧', () => {
  test('承認した数は、不承認の回答を数えない', () => {
    expect(approvalCount(request())).toBe(0);
    expect(approvalCount(request({ rank: 3, reviews: [{ userId: 'u2', decision: 'APPROVE' }, { userId: 'u3', decision: 'REJECT' }] }))).toBe(1);
  });

  test('処理中を古い順に先に、終わった申請と直接の変更を新しい順にあとに並べる', () => {
    const at = (m: number) => new Date(Date.UTC(2026, 11, 3, 10, m));
    const list = [
      { id: 'a', status: 'REJECTED' as const, createdAt: at(0) },
      { id: 'b', status: 'APPROVED' as const, createdAt: at(2) },
      { id: 'c', status: 'APPLIED' as const, createdAt: at(5) },
      { id: 'd', status: 'PENDING' as const, createdAt: at(1) },
      { id: 'e', status: 'APPLIED' as const, createdAt: at(10).toISOString() },
    ];
    expect(orderChangeRequests(list).map((r) => r.id)).toEqual(['d', 'b', 'e', 'c', 'a']);
    // 元の配列は変えない
    expect(list.map((r) => r.id)).toEqual(['a', 'b', 'c', 'd', 'e']);
  });
});

describe('稼働時間帯', () => {
  const at = (h: number, m: number) => new Date(2026, 11, 11, h, m);
  test('「終日」か「08:00〜18:00」の形だけを受け付け、始まりと終わりが同じ時刻は断る', () => {
    expect(checkSettingValue('hours', '終日')).toEqual({ ok: true });
    expect(checkSettingValue('hours', '08:00〜18:00')).toEqual({ ok: true });
    expect(checkSettingValue('hours', '22:00～06:00')).toEqual({ ok: true });
    expect(checkSettingValue('hours', '08:00-18:00')).toEqual({ ok: true });
    expect(checkSettingValue('hours', '8:00〜18:00')).toEqual({ ok: false, refusal: { code: 'INVALID_OPERATING_HOURS' } });
    expect(checkSettingValue('hours', '08:00〜24:00')).toEqual({ ok: false, refusal: { code: 'INVALID_OPERATING_HOURS' } });
    expect(checkSettingValue('hours', '朝から夕方まで')).toEqual({ ok: false, refusal: { code: 'INVALID_OPERATING_HOURS' } });
    expect(checkSettingValue('hours', '08:00〜08:00')).toEqual({ ok: false, refusal: { code: 'SAME_OPERATING_HOURS' } });
  });
  test('始まりは中、終わりは外。日付をまたぐ幅も読める', () => {
    const day = parseOperatingHours('08:00〜18:00');
    expect(day).toEqual({ allDay: false, start: 480, end: 1080, text: '08:00〜18:00' });
    const h = day as OperatingHours;
    expect([at(7, 59), at(8, 0), at(17, 59), at(18, 0)].map((d) => isWithinOperatingHours(h, d))).toEqual([false, true, true, false]);
    const night = operatingHoursOf('22:00-06:00');
    expect(night).toMatchObject({ text: '22:00〜06:00' });
    expect([at(21, 59), at(22, 0), at(5, 59), at(6, 0), at(12, 0)].map((d) => isWithinOperatingHours(night, d))).toEqual([false, true, true, false, false]);
  });
  test('保存されていない・形に合わない値は「終日」として読む', () => {
    expect(operatingHoursOf(undefined)).toEqual({ allDay: true });
    expect(operatingHoursOf('前の自由文')).toEqual({ allDay: true });
    expect(isWithinOperatingHours({ allDay: true }, at(3, 0))).toBe(true);
  });
});
