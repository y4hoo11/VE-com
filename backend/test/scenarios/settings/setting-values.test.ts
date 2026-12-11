// spec/settings/setting-values.feature のシナリオのテスト。外の窓口（HTTP の API・DB）だけを通す（docs/architecture.md の 16.1）
//
// Background の管理者 kanri_a は、テストごとに作ってログインする。設定はどれも既定値なので入れない。
// 端末の側で断ること（SETTINGS-065）は、frontend のテスト（shared/store/settingValue.test.ts）が確かめる。
// 書いていないもの（@ready のまま）：SETTINGS-062・064・103〜106・108・109・119（作り直してから）
import { expect, test } from 'vitest';
import { setupScenario, testDb, type ApiClient, type ApiResponse } from '../../support';

const world = setupScenario();

const PLEDGES = ['上記の安全ルールを守り、関係者に周知します。', '問題が起きたときは、直ちに報告し、元の値へ戻す申請をします。', '安全上限を超える運用は行いません。'];

/** 理由・効果・安全のルール案・誓約をそろえて申請する */
const submit = (as: ApiClient, key: string, value: string) =>
  as.post('/change-requests', { key, value, reason: '運用を見直すため', effect: '運用が楽になる', safetyRule: '変えたあと1週間は様子を見る', pledges: PLEDGES });

async function valueOf(as: ApiClient, key: string): Promise<string> {
  const res = await as.get<{ values: Record<string, string> }>('/settings');
  expect(res.status).toBe(200);
  return res.body.values[key];
}

const expectError = (res: ApiResponse, status: number, error: string) => expect({ status: res.status, body: res.body }).toEqual({ status, body: { error } });

// =====================================================================
// Rule: 値は、項目ごとの範囲の中でだけ受け付ける
// =====================================================================

test.each([
  { label: 'ログの保存期間 29', key: 'logRetention', value: '29', def: '90', error: 'ログの保存期間は 30〜365 の範囲で入力してください' },
  { label: 'ログの保存期間 366', key: 'logRetention', value: '366', def: '90', error: 'ログの保存期間は 30〜365 の範囲で入力してください' },
  { label: 'バッテリー警告 9', key: 'battWarn', value: '9', def: '30', error: 'バッテリー警告のしきい値は 10〜50 の範囲で入力してください' },
  { label: 'バッテリー警告 51', key: 'battWarn', value: '51', def: '30', error: 'バッテリー警告のしきい値は 10〜50 の範囲で入力してください' },
  { label: 'バッテリー警告 30.5', key: 'battWarn', value: '30.5', def: '30', error: 'バッテリー警告のしきい値は整数で入力してください' },
  { label: '最高速度 0.51', key: 'maxSpeed', value: '0.51', def: '0.40', error: '最高速度は 0.12〜0.50 の範囲で入力してください' },
  { label: '最高速度「速い」', key: 'maxSpeed', value: '速い', def: '0.40', error: '最高速度は数値で入力してください' },
  { label: '障害物の距離 0.1', key: 'obstacle', value: '0.1', def: '0.45', error: '障害物検知で減速・停止を始める距離は 0.2〜2 の範囲で入力してください' },
  { label: '使用する地図「倉庫 A」', key: 'map', value: '倉庫 A', def: 'demo_map', error: '地図の名前は英数字・「_」「-」で入力してください（例: warehouse_a）' },
  { label: '自動割り当て「on」', key: 'autoDispatch', value: 'on', def: 'OFF', error: '自動割り当ては ON か OFF です' },
  { label: 'ログの保存期間が空', key: 'logRetention', value: '', def: '90', error: '希望する値を入力してください' },
])('SETTINGS-060 範囲の外・整数でない・数でない・地図の名前に空白・小文字の on・空の値（$label）は、申請を断り、値は変わらない', async ({ key, value, def, error }) => {
  const kanri = await world.api.loginAs('ADMIN', 'kanri_a');

  expectError(await submit(kanri, key, value), 400, error);
  // 申請はできず、値は既定値のまま
  expect(await testDb().settingChangeRequest.count()).toBe(0);
  expect(await valueOf(kanri, key)).toBe(def);
});

test.each([
  { label: '割り当てない電池残量を 30 に', key: 'battMin', value: '30' },
  { label: 'バッテリー警告を 20 に', key: 'battWarn', value: '20' },
])('SETTINGS-061 $label して、割り当てない電池残量がバッテリー警告より小さくならなくなる申請は、断り、値は変わらない', async ({ key, value }) => {
  // バッテリー警告 30・割り当てない電池残量 20 は既定値
  const kanri = await world.api.loginAs('ADMIN', 'kanri_a');

  expectError(await submit(kanri, key, value), 400, '「割り当てない電池残量」は「バッテリー警告」より小さくしてください');
  expect(await testDb().settingChangeRequest.count()).toBe(0);
  expect(await valueOf(kanri, 'battWarn')).toBe('30');
  expect(await valueOf(kanri, 'battMin')).toBe('20');
});
