// 立入禁止エリアの値の形と、足す・消すで決まる危険度の単体テスト（spec/settings/change-requests.feature の SETTINGS-113・114）
import { describe, expect, test } from 'vitest';
import { canChangeDirectly, changeRank, decideSubmit, needsPledge, CHANGE_REQUEST_PLEDGES } from './approvals.js';
import { formatKeepout, keepoutRemoves, KEEPOUT_UNSET, parseKeepout } from './keepout.js';
import { checkSettingValue, normalizeSettingValue } from './validation.js';

const A = { x1: 2, y1: 0, x2: 4, y2: 1 };
const B = { x1: 5, y1: 0, x2: 6, y2: 1 };
const value = (rects: (typeof A)[], mapId = 'warehouse_a') => formatKeepout({ [mapId]: rects });

describe('値の形', () => {
  test('「未設定」は四角なし。四角が無くなったら「未設定」に戻す', () => {
    expect(parseKeepout(KEEPOUT_UNSET)).toEqual({});
    expect(formatKeepout({})).toBe(KEEPOUT_UNSET);
    expect(formatKeepout({ warehouse_a: [] })).toBe(KEEPOUT_UNSET);
  });
  test('地図ごとの四角の一覧を JSON で保存し、読み戻せる。並びと重なりはそろえる', () => {
    const v = formatKeepout({ warehouse_a: [B, A, A], demo_map: [A] });
    expect(v).toBe('{"demo_map":[{"x1":2,"y1":0,"x2":4,"y2":1}],"warehouse_a":[{"x1":2,"y1":0,"x2":4,"y2":1},{"x1":5,"y1":0,"x2":6,"y2":1}]}');
    expect(parseKeepout(v)).toEqual({ demo_map: [A], warehouse_a: [A, B] });
  });
  test('前の作りの自由文・形の合わない値は読めない（null）', () => {
    for (const raw of ['倉庫の奥', '[]', '{"warehouse_a":{}}', '{"a b":[]}', '{"warehouse_a":[{"x1":4,"y1":0,"x2":2,"y2":1}]}', '{"warehouse_a":[{"x1":2,"y1":1,"x2":4,"y2":1}]}', '{"warehouse_a":[{"x1":2,"y1":0,"x2":4}]}', '{"warehouse_a":[{"x1":"2","y1":0,"x2":4,"y2":1}]}']) {
      expect(parseKeepout(raw)).toBeNull();
    }
  });
  test('値のチェック：読めない値は断り、長さ（500文字）は数えない', () => {
    expect(checkSettingValue('keepout', '倉庫の奥')).toEqual({ ok: false, refusal: { code: 'INVALID_KEEPOUT' } });
    const many = value(Array.from({ length: 40 }, (_, i) => ({ x1: i, y1: 0, x2: i + 0.5, y2: 1 })));
    expect(many.length).toBeGreaterThan(500);
    expect(checkSettingValue('keepout', many)).toEqual({ ok: true });
  });
  test('保存する形にそろえる（立入禁止エリアだけ）', () => {
    expect(normalizeSettingValue('keepout', '{"warehouse_a":[{"x1":5,"y1":0,"x2":6,"y2":1},{"x1":2,"y1":0,"x2":4,"y2":1}]}')).toBe(value([A, B]));
    expect(normalizeSettingValue('keepout', '{"warehouse_a":[]}')).toBe(KEEPOUT_UNSET);
    expect(normalizeSettingValue('hours', ' 終日')).toBe(' 終日');
  });
});

describe('足す・消すで決まる危険度', () => {
  test('SETTINGS-113・114 足すだけなら L2（効果が要り、承認1人、管理者は直接変えられる）', () => {
    const rank = changeRank('keepout', value([A]), value([A, B]));
    expect(rank).toBe(2);
    expect(changeRank('keepout', KEEPOUT_UNSET, value([A]))).toBe(2);
    expect(canChangeDirectly({ rank })).toBe(true);
    expect(needsPledge({ rank })).toBe(false);
    expect(decideSubmit({ rank }, { reason: '通路の工事', effect: '', safetyRule: '', pledges: [] })).toBe('EFFECT_REQUIRED');
    expect(decideSubmit({ rank }, { reason: '通路の工事', effect: '近づかない', safetyRule: '', pledges: [] })).toBeNull();
  });
  test('SETTINGS-113・114 1つでも消すなら、足すのと混ざっていても L3（安全のルール案と誓約、承認2人、直接は変えられない）', () => {
    for (const [cur, req] of [
      [value([A]), KEEPOUT_UNSET],
      [value([A]), value([B])],
      [value([A, B]), value([B])],
      [formatKeepout({ warehouse_a: [A], demo_map: [A] }), value([A])],
    ]) {
      expect(keepoutRemoves(cur, req)).toBe(true);
      expect(changeRank('keepout', cur, req)).toBe(3);
    }
    expect(canChangeDirectly({ rank: 3 })).toBe(false);
    expect(decideSubmit({ rank: 3 }, { reason: '通路の工事', effect: '近づかない', safetyRule: '', pledges: [] })).toBe('SAFETY_RULE_REQUIRED');
    expect(decideSubmit({ rank: 3 }, { reason: '通路の工事', effect: '近づかない', safetyRule: '工事の間は手で動かす', pledges: [...CHANGE_REQUEST_PLEDGES] })).toBeNull();
  });
  test('前の作りの自由文を置き換えるのは、消すことになるので L3', () => {
    expect(changeRank('keepout', '倉庫の奥', value([A]))).toBe(3);
  });
  test('ほかの項目は、表の危険度のまま', () => {
    expect(changeRank('maxSpeed', '0.40', '0.30')).toBe(3);
    expect(changeRank('battWarn', '30', '35')).toBe(2);
    expect(changeRank('logRetention', '90', '120')).toBe(1);
  });
});
