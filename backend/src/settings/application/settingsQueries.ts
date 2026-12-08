// settings/application/settingsQueries.ts
// 設定の値を読む（画面の GET /api/settings と、ほかのコンテキストの問い合わせ口）と、申請の一覧。
// ほかのコンテキスト（運行管理：自動割り当ての ON/OFF・電池のしきい値・使う地図、地図：使う地図）は、main/ から関数で受け取る
import { SETTING_ITEMS, activeMapId, autoDispatchEnabled, opsSettings, seesAllChangeRequests, settingValues, type OpsSettings, type SettingKey } from '@ve-con/domain';
import type { Actor, ChangeRequestRecord, ChangeRequests, SettingsStore } from './ports';

/** 申請の一覧で返す最大の件数 */
const LIST_LIMIT = 200;

export function makeSettingsQueries(deps: { store: SettingsStore; requests: ChangeRequests }) {
  const { store, requests } = deps;
  return {
    /** 運行の設定と、申請できる全項目の今の値（保存されていない項目は既定値） */
    async current(): Promise<{ ops: OpsSettings; values: Record<SettingKey, string> }> {
      const stored = await store.readStored();
      return { ops: opsSettings(stored), values: settingValues(stored) };
    },
    async ops(): Promise<OpsSettings> {
      return opsSettings(await store.readStored());
    },
    async activeMapId(): Promise<string> {
      return activeMapId(await store.readStored());
    },
    async autoDispatchEnabled(): Promise<boolean> {
      return autoDispatchEnabled(await store.readStored());
    },
    /** 設定「ログの保存期間」[日]。数でなければ既定値 */
    async logRetentionDays(): Promise<number> {
      const n = Number(settingValues(await store.readStored()).logRetention);
      return Number.isInteger(n) && n > 0 ? n : Number(SETTING_ITEMS.logRetention.def);
    },
    /** 管理者はすべて（変更履歴を含む）、それ以外は自分の申請だけ。新しい順 */
    listChangeRequests(actor: Actor): Promise<ChangeRequestRecord[]> {
      return requests.list(seesAllChangeRequests(actor.role) ? { limit: LIST_LIMIT } : { requestedBy: actor.id, limit: LIST_LIMIT });
    },
  };
}

export type SettingsQueries = ReturnType<typeof makeSettingsQueries>;
