// 設定の希望する値を、運行管理システムに送る前に端末の側で確かめる（spec/settings/setting-values.feature の SETTINGS-065）
// - 範囲・整数か・地図の名前の形・電池の2つの順番は、運行管理システムと同じ決まり（packages/domain の checkSettingValue・checkBatteryOrder）で確かめる。
//   書き写すと、範囲などを片方だけ変えたときに食い違うため
// - 知らせる文は、運行管理システムが断るときの文（backend の settings/wording.ts の settingValueMessage）を写したもの。
//   文は端末と運行管理システムで共有しない（docs/architecture.md の 12.1）ので、どちらかの文を変えるときは、もう片方も一緒に変える
import { checkBatteryOrder, checkSettingValue, isSettingKey, opsSettings, type SettingValueRefusal } from '@ve-con/domain';
import { MAP_IDS } from './map';

/** 範囲の数を文にする（digits があればその桁数で。最高速度は 0.12〜0.50） */
export const fmtNumber = (n: number, digits?: number) => (digits === undefined ? String(n) : n.toFixed(digits));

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
      return '「割り当てない電池残量」は「バッテリー警告」より小さくしてください';
  }
}

/**
 * 希望する値が決まりに合わなければ、知らせる文を返す。合えば null。
 * values は全項目の今の値（電池の2つの順番と、今の値と同じかを見る）。前後の空白は取って確かめる（運行管理システムも取る）。
 * 確かめる順番も運行管理システムと同じ（値の決まり → 今の値と同じか）
 */
export function valueError(key: string, raw: string, values: Record<string, string>): string | null {
  if (!isSettingKey(key)) return 'この項目は申請できません';
  const v = raw.trim();
  const check = checkSettingValue(key, v);
  if (check.ok === false) return settingValueMessage(check.refusal);
  // 使用する地図は、画面で示せる地図だけ（運行管理システムも地図のファイルで確かめる。SETTINGS-119）
  if (key === 'map' && !MAP_IDS.includes(v)) return settingValueMessage({ code: 'UNKNOWN_MAP', mapId: v });
  if (check.ok === 'NEEDS_OPS') {
    const order = checkBatteryOrder(check.key, check.value, opsSettings(values));
    if (order) return settingValueMessage(order);
  }
  return v === values[key] ? '現在の値と同じです' : null;
}
