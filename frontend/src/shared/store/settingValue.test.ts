import { describe, expect, test } from 'vitest';
import { valueError } from './settingValue';

// 全項目の今の値（どれも既定値）
const DEFAULTS: Record<string, string> = {
  logRetention: '90',
  loginHours: '12',
  battWarn: '30',
  battMin: '20',
  hours: '終日',
  maxSpeed: '0.40',
  obstacle: '0.45',
  keepout: '未設定',
  map: 'demo_map',
  autoDispatch: 'OFF',
};

// 文は spec/settings/setting-values.feature の SETTINGS-060・061 の例と同じ（運行管理システムのシナリオのテストも同じ文を確かめる）
describe('SETTINGS-065: 端末の側でも、運行管理システムと同じ表・同じ文で、決まりに合わない値を知らせる', () => {
  test('範囲の外の値（バッテリー警告 60）は、運行管理システムと同じ文で知らせる', () => {
    expect(valueError('battWarn', '60', DEFAULTS)).toBe('バッテリー警告のしきい値は 10〜50 の範囲で入力してください');
  });

  test.each([
    ['ログの保存期間 29', 'logRetention', '29', 'ログの保存期間は 30〜365 の範囲で入力してください'],
    ['ログの保存期間 366', 'logRetention', '366', 'ログの保存期間は 30〜365 の範囲で入力してください'],
    ['バッテリー警告 9', 'battWarn', '9', 'バッテリー警告のしきい値は 10〜50 の範囲で入力してください'],
    ['バッテリー警告 30.5', 'battWarn', '30.5', 'バッテリー警告のしきい値は整数で入力してください'],
    ['最高速度 0.51', 'maxSpeed', '0.51', '最高速度は 0.12〜0.50 の範囲で入力してください'],
    ['最高速度「速い」', 'maxSpeed', '速い', '最高速度は数値で入力してください'],
    ['障害物の距離 0.1', 'obstacle', '0.1', '障害物検知で減速・停止を始める距離は 0.2〜2 の範囲で入力してください'],
    ['使用する地図「倉庫 A」', 'map', '倉庫 A', '地図の名前は英数字・「_」「-」で入力してください（例: warehouse_a）'],
    ['自動割り当て「on」', 'autoDispatch', 'on', '自動割り当ては ON か OFF です'],
    ['稼働時間帯「朝から夕方」（SETTINGS-060）', 'hours', '朝から夕方', '稼働時間帯は「終日」か、「08:00〜18:00」のような時刻の幅で入力してください'],
    ['稼働時間帯 08:00〜08:00（SETTINGS-060）', 'hours', '08:00〜08:00', '稼働時間帯の始まりと終わりは、違う時刻にしてください'],
    ['使用する地図 nai_map（画面で示せる地図に無い。SETTINGS-119）', 'map', 'nai_map', '地図 nai_map はありません'],
    ['ログの保存期間が空', 'logRetention', '', '希望する値を入力してください'],
    ['ログの保存期間が空白だけ', 'logRetention', '   ', '希望する値を入力してください'],
    ['割り当てない電池残量を 30 に（SETTINGS-061）', 'battMin', '30', '「割り当てない電池残量」は「バッテリー警告」より小さくしてください'],
    ['バッテリー警告を 20 に（SETTINGS-061）', 'battWarn', '20', '「割り当てない電池残量」は「バッテリー警告」より小さくしてください'],
    ['今と同じ値', 'battWarn', '30', '現在の値と同じです'],
  ])('%s なら知らせる', (_label, key, value, text) => {
    expect(valueError(key, value, DEFAULTS)).toBe(text);
  });

  test.each([
    ['ログの保存期間 365', 'logRetention', '365'],
    ['最高速度 0.12（前後に空白）', 'maxSpeed', ' 0.12 '],
    ['バッテリー警告 21', 'battWarn', '21'],
    ['使用する地図 warehouse_a', 'map', 'warehouse_a'],
    ['自動割り当て ON', 'autoDispatch', 'ON'],
    ['稼働時間帯 08:00〜18:00', 'hours', '08:00〜18:00'],
    ['稼働時間帯 22:00～06:00（全角の～）', 'hours', '22:00～06:00'],
  ])('%s なら通す', (_label, key, value) => {
    expect(valueError(key, value, DEFAULTS)).toBeNull();
  });
});
