// map/mapId.ts
// 地図の名前（地図ファイルの名前）のルールと、まだ設定が保存されていないときに使う地図（backend の map/activeMap.ts から移した。今のまま）。何にも依存しない

/** 設定「使用する地図の切り替え」が一度も保存されていないときの地図 */
export const DEFAULT_MAP_ID = 'demo_map';

/** 地図の名前に使える文字（英数字・「_」「-」、1〜64文字） */
export const isMapId = (v: string): boolean => /^[A-Za-z0-9_-]{1,64}$/.test(v);
