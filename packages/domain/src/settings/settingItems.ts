// settings/settingItems.ts
// 設定項目の一覧（申請できる項目・ランク・既定値・数の範囲）と、運行の設定（電池のしきい値）の読み方。
// backend の settings/changeRequestController.ts・settingsController.ts から、backend の今の中身のまま移した（frontend の shared/store/data.ts との食い違いは直していない。docs/architecture.md の 12.1）。
// 項目とランクは setting_classification.xlsx に合わせる。DB（system_settings）のキーは backend の settings/outbound/prismaSettings.ts が持つ。何にも依存しない
import { DEFAULT_MAP_ID } from '../map/mapId.js';

export type SettingRank = 1 | 2 | 3;

export interface SettingItem {
  label: string;
  rank: SettingRank;
  /** まだ保存されていないときの値 */
  def: string;
  num?: { min: number; max: number; int?: boolean };
}

/** 設定「自動割り当て」の値は ON / OFF。一度も保存していなければ OFF */
export const AUTO_DISPATCH_DEFAULT = 'OFF';

// 申請できる項目（L4 は企業から申請できないので入れない）
export const SETTING_ITEMS = {
  logRetention: { label: 'ログの保存期間', rank: 1, def: '90', num: { min: 30, max: 365, int: true } },
  // 時間。変えた値は次にログインしたときから効く（AUTH-001・007、SETTINGS-104）
  loginHours: { label: 'ログインが有効な時間', rank: 1, def: '12', num: { min: 1, max: 72, int: true } },
  battWarn: { label: 'バッテリー警告のしきい値', rank: 2, def: '30', num: { min: 10, max: 50, int: true } },
  battMin: { label: '割り当てない残量（充電に戻る基準）', rank: 2, def: '20', num: { min: 10, max: 50, int: true } },
  hours: { label: '稼働時間帯（走行を許可する時間）', rank: 2, def: '終日' },
  waypoints: { label: '登録地点（経由地・目的地）の追加・位置変更', rank: 2, def: '現在の登録地点' },
  // m/s。車両の自律走行の速さ（VCTRL-060）にそろえた（spec/settings/setting-values.feature の冒頭。前は km/h で既定 5・範囲 1〜6）
  maxSpeed: { label: '最高速度', rank: 3, def: '0.40', num: { min: 0.12, max: 0.5 } },
  obstacle: { label: '障害物検知で減速・停止を始める距離', rank: 3, def: '0.45', num: { min: 0.2, max: 2 } },
  keepout: { label: '立入禁止エリアの追加・削除', rank: 3, def: '未設定' },
  // 変更すると全車両の地図が切り替わる（backend の map が配る。車両は止まってから切り替える）
  map: { label: '使用する地図の切り替え', rank: 2, def: DEFAULT_MAP_ID },
  // ON にすると、割り当て待ちのタスクを出発地に一番近い空き車両へ自動で割り当てる（運行管理）
  // 【仮】ランクは setting_classification.xlsx にまだ無いので仮に L2
  autoDispatch: { label: '自動割り当て', rank: 2, def: AUTO_DISPATCH_DEFAULT },
} as const satisfies Record<string, SettingItem>;

export type SettingKey = keyof typeof SETTING_ITEMS;

export const SETTING_KEYS = Object.keys(SETTING_ITEMS) as SettingKey[];

/** 申請・変更できる項目か（送られたキーを確かめる） */
export const isSettingKey = (key: string): key is SettingKey => Object.prototype.hasOwnProperty.call(SETTING_ITEMS, key);

export const settingItem = (key: SettingKey): SettingItem => SETTING_ITEMS[key];

/** 保存されている値（キー → 値。保存されていない項目は入っていない） */
export type StoredSettings = Partial<Record<SettingKey, string>>;

/** 全項目の今の値（保存されていない項目は既定値） */
export function settingValues(stored: StoredSettings): Record<SettingKey, string> {
  const out = {} as Record<SettingKey, string>;
  for (const k of SETTING_KEYS) out[k] = stored[k] ?? SETTING_ITEMS[k].def;
  return out;
}

/** 運行の設定（電池のしきい値 [%]） */
export interface OpsSettings {
  battWarn: number; // これより少ないと警告（黄色）
  battMin: number; // これより少ない車両にはタスクを割り当てない（赤）
}

export const OPS_DEFAULTS: OpsSettings = { battWarn: 30, battMin: 20 };

/** 運行の設定を読む（保存されていない・数でない項目は既定値） */
export function opsSettings(stored: StoredSettings): OpsSettings {
  const read = (k: keyof OpsSettings) => {
    const n = Number(stored[k]);
    return Number.isFinite(n) ? n : OPS_DEFAULTS[k];
  };
  return { battWarn: read('battWarn'), battMin: read('battMin') };
}

/** 全車両が使う地図（保存されていない・空なら既定の地図） */
export const activeMapId = (stored: StoredSettings): string => stored.map || DEFAULT_MAP_ID;

/** 設定「ログインが有効な時間」[時間]（保存されていない・正の整数でなければ既定値。AUTH-001・007） */
export function loginHours(stored: StoredSettings): number {
  const n = Number(stored.loginHours);
  return Number.isInteger(n) && n > 0 ? n : Number(SETTING_ITEMS.loginHours.def);
}

/** 設定「自動割り当て」が ON か */
export const autoDispatchEnabled = (stored: StoredSettings): boolean => (stored.autoDispatch ?? AUTO_DISPATCH_DEFAULT) === 'ON';
