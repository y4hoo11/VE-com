// settings/application/events.ts
// 設定と承認のドメインイベント。ユースケースは画面にも車両にも直接知らせず、イベントを publish する。
// 知らせる順番（設定の知らせ → 申請の知らせ → 地図の配信）を前の changeRequestController.ts のまま保つため、ユースケースが順に並べて publish する（docs/architecture.md の 12.3）。
// 購読者は main/settings.ts（画面への知らせ）・main/map.ts（地図を配る）・main/dispatch.ts（自動割り当てのやり直し）でつなぐ
import type { OpsSettings, SettingKey } from '@ve-con/domain';
import type { SettingNoticeView } from './notices';

export type SettingsEvent =
  /** 設定の値が変わった（自動割り当ての ON/OFF・電池のしきい値・地図などが変わったかもしれない）。知らせる今の値を付ける */
  | { type: 'SettingsChanged'; key: SettingKey; ops: OpsSettings; values: Record<SettingKey, string> }
  /** 申請が増えた・変わった（画面は申請の一覧を取り直す） */
  | { type: 'ChangeRequestsChanged' }
  /** 使う地図が変わった（全車両の地図を切り替える） */
  | { type: 'ActiveMapChanged'; mapId: string }
  /** 審査を待つ申請が来た。to は知らせる管理者（申請した人を除く。SETTINGS-076） */
  | { type: 'ReviewRequested'; to: string[]; requestId: string; settingLabel: string; rank: number; requestedByName: string }
  /** 申請が変更待ちになった。to は承認した管理者（SETTINGS-086） */
  | { type: 'ApplyRequested'; to: string[]; requestId: string; settingKey: string; settingLabel: string; requestedValue: string }
  /** 利用者ごとのお知らせを作った（不承認・設定が変わった。SETTINGS-091・115） */
  | { type: 'NoticesCreated'; notices: { userId: string; notice: SettingNoticeView }[] };

export interface SettingsEventPublisher {
  publish(events: readonly SettingsEvent[]): void;
}
