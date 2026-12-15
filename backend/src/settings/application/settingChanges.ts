// settings/application/settingChanges.ts
// 申請・反映・直接の変更で使う、値のチェック（今の電池のしきい値が要るときだけ読む）と、書き換えたあとに知らせるイベント。
// 断る理由の型もここに置く（文と HTTP の状態コードは settings/wording.ts）
import {
  checkBatteryOrder,
  checkSettingValue,
  opsSettings,
  settingValues,
  type ApplyRefusal,
  type ReviewInputRefusal,
  type ReviewRefusal,
  type SettingKey,
  type SettingValueRefusal,
  type SubmitRefusal,
  type WithdrawRefusal,
} from '@ve-con/domain';
import type { SettingsEvent } from './events';
import type { ChangeRequestRecord, KnownMaps, SettingsStore, Signatures } from './ports';

export type SettingsRefusalCode =
  | 'UNKNOWN_ITEM'
  | 'NOT_FOUND'
  | 'SAME_AS_CURRENT'
  | 'OPEN_REQUEST_EXISTS'
  | 'SIGNATURE_REQUIRED'
  | 'SIGNATURE_MISMATCH'
  | 'NEEDS_APPROVAL'
  | SubmitRefusal
  | ReviewInputRefusal
  | ReviewRefusal
  | WithdrawRefusal
  | ApplyRefusal;

export type SettingsRefusal =
  | { code: 'INVALID_VALUE'; refusal: SettingValueRefusal }
  /** 申請した人を除いた管理者が、要る承認の数より少ない（needed は要る承認の数） */
  | { code: 'NOT_ENOUGH_APPROVERS'; needed: number }
  | { code: SettingsRefusalCode };

export type ChangeRequestResult = { kind: 'refused'; refusal: SettingsRefusal } | { kind: 'done'; request: ChangeRequestRecord };

export const refused = (code: SettingsRefusalCode): ChangeRequestResult => ({ kind: 'refused', refusal: { code } });
export const invalidValue = (refusal: SettingValueRefusal): ChangeRequestResult => ({ kind: 'refused', refusal: { code: 'INVALID_VALUE', refusal } });

/**
 * 値が範囲内か確かめる。電池の2つは、今の設定を読んで「割り当てない電池残量 < バッテリー警告」も確かめる。
 * 使用する地図は、画面で示せる地図の一覧にあるかも確かめる（SETTINGS-119）。だめなら理由
 */
export async function checkValue(store: SettingsStore, maps: KnownMaps, key: SettingKey, raw: string): Promise<SettingValueRefusal | null> {
  const check = checkSettingValue(key, raw);
  if (check.ok === true) return key === 'map' && !maps.has(raw) ? { code: 'UNKNOWN_MAP', mapId: raw } : null;
  if (check.ok === false) return check.refusal;
  return checkBatteryOrder(check.key, check.value, opsSettings(await store.readStored()));
}

/** 設定を書き換えたあとに知らせるもの（今の値を読み直して付ける）。順番は 設定 → 申請 → 地図（前の changeRequestController.ts と同じ） */
export async function eventsAfterWrite(store: SettingsStore, key: SettingKey, value: string): Promise<SettingsEvent[]> {
  const stored = await store.readStored();
  const events: SettingsEvent[] = [{ type: 'SettingsChanged', key, ops: opsSettings(stored), values: settingValues(stored) }, { type: 'ChangeRequestsChanged' }];
  if (key === 'map') events.push({ type: 'ActiveMapChanged', mapId: value });
  return events;
}

/**
 * サイン（自分のパスワード）を確かめる。空なら SIGNATURE_REQUIRED、合わなければ SIGNATURE_MISMATCH（SETTINGS-032・075）。
 * パスワードはここで照らし合わせるだけで、どこにも残さない
 */
export async function checkSignature(signatures: Signatures, actor: { id: string }, password: string): Promise<ChangeRequestResult | null> {
  if (!password) return refused('SIGNATURE_REQUIRED');
  if (!(await signatures.matches(actor.id, password))) return refused('SIGNATURE_MISMATCH');
  return null;
}
