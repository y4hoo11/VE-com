// settings/validation.ts
// 設定の値のチェック（backend の settings/changeRequestController.ts の checkValue から、今のまま移した）。何にも依存しない。
// 理由はコードで返す（文は backend の settings/wording.ts）。
// 電池の2つ（battWarn・battMin）は「割り当てない電池残量 < バッテリー警告」を保つので、今の運行の設定が要る。
// 要るときだけ読めばよいように、2段に分ける：checkSettingValue が NEEDS_OPS を返したら、今の値を読んで checkBatteryOrder を呼ぶ
import { isMapId } from '../map/mapId.js';
import { formatKeepout, parseKeepout } from './keepout.js';
import { parseOperatingHours } from './operatingHours.js';
import { SETTING_ITEMS, type OpsSettings, type SettingItem, type SettingKey } from './settingItems.js';

/** 値の長さの上限。立入禁止エリアは四角をいくつでも足せるので、数えない（2026-12-19 に決めた。形は keepout.ts で確かめる） */
export const SETTING_VALUE_MAX = 500;

export type SettingValueRefusal =
  | { code: 'VALUE_EMPTY' }
  | { code: 'VALUE_TOO_LONG'; max: number }
  | { code: 'INVALID_MAP_ID' }
  | { code: 'UNKNOWN_MAP'; mapId: string } // 画面で示せる地図に無い（SETTINGS-119。地図の一覧はこの関数の外で確かめる）
  | { code: 'INVALID_AUTO_DISPATCH' }
  | { code: 'INVALID_KEEPOUT' } // 立入禁止エリアが、地図ごとの四角（x・y とも始まり < 終わり）の一覧として読めない
  | { code: 'INVALID_OPERATING_HOURS' } // 稼働時間帯が「終日」でも「08:00〜18:00」の形でもない
  | { code: 'SAME_OPERATING_HOURS' } // 稼働時間帯の始まりと終わりが同じ時刻
  | { code: 'NOT_A_NUMBER'; label: string; int: boolean }
  | { code: 'OUT_OF_RANGE'; label: string; min: number; max: number; digits?: number }
  | { code: 'BATTERY_ORDER' };

export type SettingValueCheck = { ok: true } | { ok: false; refusal: SettingValueRefusal } | { ok: 'NEEDS_OPS'; key: 'battWarn' | 'battMin'; value: number };

/** 値が範囲内か確かめる（電池の順番のほかは、今の設定を読まずに決まる） */
export function checkSettingValue(key: SettingKey, raw: string): SettingValueCheck {
  const item: SettingItem = SETTING_ITEMS[key];
  if (!raw) return { ok: false, refusal: { code: 'VALUE_EMPTY' } };
  if (key === 'keepout') return parseKeepout(raw) ? { ok: true } : { ok: false, refusal: { code: 'INVALID_KEEPOUT' } };
  if (raw.length > SETTING_VALUE_MAX) return { ok: false, refusal: { code: 'VALUE_TOO_LONG', max: SETTING_VALUE_MAX } };
  if (key === 'map' && !isMapId(raw)) return { ok: false, refusal: { code: 'INVALID_MAP_ID' } };
  if (key === 'autoDispatch' && raw !== 'ON' && raw !== 'OFF') return { ok: false, refusal: { code: 'INVALID_AUTO_DISPATCH' } };
  if (key === 'hours') {
    const hours = parseOperatingHours(raw);
    if ('refusal' in hours) return { ok: false, refusal: { code: hours.refusal } };
  }
  if (!item.num) return { ok: true };
  const n = Number(raw);
  if (!Number.isFinite(n) || (item.num.int && !Number.isInteger(n))) return { ok: false, refusal: { code: 'NOT_A_NUMBER', label: item.label, int: !!item.num.int } };
  if (n < item.num.min || n > item.num.max) return { ok: false, refusal: { code: 'OUT_OF_RANGE', label: item.label, min: item.num.min, max: item.num.max, ...(item.num.digits === undefined ? {} : { digits: item.num.digits }) } };
  if (key === 'battWarn' || key === 'battMin') return { ok: 'NEEDS_OPS', key, value: n };
  return { ok: true };
}

/** 電池の2つ：変えたあとも「割り当てない電池残量 < バッテリー警告」になるか。ならなければ理由 */
export function checkBatteryOrder(key: 'battWarn' | 'battMin', value: number, ops: OpsSettings): SettingValueRefusal | null {
  const warn = key === 'battWarn' ? value : ops.battWarn;
  const min = key === 'battMin' ? value : ops.battMin;
  return min >= warn ? { code: 'BATTERY_ORDER' } : null;
}

/**
 * 保存する形にそろえる（値のチェックを通ったあとに使う）。立入禁止エリアは、地図・四角の並びをそろえた文字列にする（keepout.ts の formatKeepout）。
 * ほかの項目はそのまま
 */
export function normalizeSettingValue(key: SettingKey, raw: string): string {
  if (key !== 'keepout') return raw;
  const areas = parseKeepout(raw);
  return areas ? formatKeepout(areas) : raw;
}
