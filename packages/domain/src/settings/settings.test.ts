// settings の単体テスト（設定項目・値のチェック・承認の数と申請のルール）。シナリオ（spec/settings/）はまだ無いので ID は付けない
import { describe, expect, test } from 'vitest';
import {
  activeMapId,
  autoDispatchEnabled,
  isSettingKey,
  opsSettings,
  settingValues,
  SETTING_ITEMS,
} from './settingItems.js';
import { checkBatteryOrder, checkSettingValue } from './validation.js';
import {
  approvalsNeeded,
  canChangeDirectly,
  decideApply,
  decideReview,
  decideSubmit,
  decideWithdraw,
  readReviewDecision,
  seesAllChangeRequests,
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
  test('項目の一覧にないキー（Object の組み込みの名前も）は受け付けない', () => {
    expect(isSettingKey('battWarn')).toBe(true);
    expect(isSettingKey('toString')).toBe(false);
    expect(isSettingKey('')).toBe(false);
  });
});

describe('値のチェック', () => {
  test('空・長すぎ・地図の名前・ON/OFF', () => {
    expect(checkSettingValue('hours', '')).toEqual({ ok: false, refusal: { code: 'VALUE_EMPTY' } });
    expect(checkSettingValue('hours', 'x'.repeat(501))).toEqual({ ok: false, refusal: { code: 'VALUE_TOO_LONG', max: 500 } });
    expect(checkSettingValue('hours', 'x'.repeat(500))).toEqual({ ok: true });
    expect(checkSettingValue('map', 'a b')).toEqual({ ok: false, refusal: { code: 'INVALID_MAP_ID' } });
    expect(checkSettingValue('autoDispatch', 'on')).toEqual({ ok: false, refusal: { code: 'INVALID_AUTO_DISPATCH' } });
  });
  test('数の項目：整数・範囲', () => {
    expect(checkSettingValue('logRetention', '30.5')).toEqual({ ok: false, refusal: { code: 'NOT_A_NUMBER', label: SETTING_ITEMS.logRetention.label, int: true } });
    expect(checkSettingValue('maxSpeed', 'abc')).toEqual({ ok: false, refusal: { code: 'NOT_A_NUMBER', label: SETTING_ITEMS.maxSpeed.label, int: false } });
    expect(checkSettingValue('maxSpeed', '7')).toEqual({ ok: false, refusal: { code: 'OUT_OF_RANGE', label: SETTING_ITEMS.maxSpeed.label, min: 1, max: 6 } });
    expect(checkSettingValue('maxSpeed', '6')).toEqual({ ok: true });
  });
  test('電池の2つは、今の設定と比べる（割り当てない残量 < 警告する残量）', () => {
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
    const base = { reason: 'r', effect: 'e', safetyRule: 's', pledged: true };
    expect(decideSubmit(SETTING_ITEMS.logRetention, { ...base, effect: '' })).toBeNull();
    expect(decideSubmit(SETTING_ITEMS.battWarn, { ...base, reason: '' })).toBe('REASON_REQUIRED');
    expect(decideSubmit(SETTING_ITEMS.battWarn, { ...base, effect: '' })).toBe('EFFECT_REQUIRED');
    expect(decideSubmit(SETTING_ITEMS.maxSpeed, { ...base, safetyRule: '' })).toBe('SAFETY_RULE_REQUIRED');
    expect(decideSubmit(SETTING_ITEMS.maxSpeed, { ...base, pledged: false })).toBe('PLEDGE_REQUIRED');
  });
  test('承認・不承認の読み方（不承認はコメント必須）', () => {
    expect(readReviewDecision('X', '')).toEqual({ refusal: 'DECISION_REQUIRED' });
    expect(readReviewDecision('REJECT', '')).toEqual({ refusal: 'REJECT_COMMENT_REQUIRED' });
    expect(readReviewDecision('APPROVE', '')).toEqual({ decision: 'APPROVE' });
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
  test('取り下げは本人が承認待ちのときだけ、反映は承認した管理者が承認済みのときだけ', () => {
    expect(decideWithdraw(request(), 'u2')).toBe('NOT_OWN_REQUEST');
    expect(decideWithdraw(request({ status: 'APPROVED' }), 'u1')).toBe('NOT_PENDING');
    expect(decideWithdraw(request(), 'u1')).toBeNull();
    const approved = request({ status: 'APPROVED', reviews: [{ userId: 'u2', decision: 'APPROVE' }] });
    expect(decideApply(request(), 'u2')).toBe('NOT_APPROVED');
    expect(decideApply(approved, 'u3')).toBe('NOT_APPROVER');
    expect(decideApply(approved, 'u2')).toBeNull();
  });
});
