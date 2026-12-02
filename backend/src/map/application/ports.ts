// map/application/ports.ts
// 地図の application が外を呼ぶ口（ポート）。実装は map/outbound/、組み立ては main/map.ts（docs/architecture.md の 11・12章）
import type { Waypoint } from '@ve-con/domain';

export type { Logger } from '../../shared/application/logger';

/** 地図ごとの地点の一覧を読む口（ファイル。書き換わっていたら読み直す） */
export interface WaypointSource {
  list(mapId: string): Waypoint[];
}

/** 使う地図を全車両に配る口（MQTT。あとから起動した車両にも届く形で送る） */
export interface ActiveMapPublisher {
  publish(mapId: string): void;
}

/** 今の設定の「使う地図」を読む口（設定と承認のコンテキストが持つ。main/map.ts から関数で渡す） */
export interface ActiveMapSetting {
  activeMapId(): Promise<string>;
}
