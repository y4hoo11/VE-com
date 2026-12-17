// settings/application/settingsQueries.ts
// 設定の値を読む（画面の GET /api/settings と、ほかのコンテキストの問い合わせ口）と、申請の一覧・処理中の申請の要約。
// ほかのコンテキスト（運行管理：自動割り当ての ON/OFF・電池のしきい値・使う地図、地図：使う地図）は、main/ から関数で受け取る
import { SETTING_ITEMS, activeMapId, loginHours, operatingHoursOf, type OperatingHours, autoDispatchEnabled, opsSettings, orderChangeRequests, seesAllChangeRequests, settingValues, type ChangeRequestStatus, type OpsSettings, type SettingKey } from '@ve-con/domain';
import type { Actor, ChangeRequestRecord, ChangeRequests, SettingChange, SettingChanges, SettingsStore } from './ports';

/** 申請の一覧で返す、終わった申請と直接の変更の記録の最大の件数（処理中の申請は、ほかに全部返す） */
const LIST_LIMIT = 200;

/** 処理中の申請の要約。オペレーター・閲覧者にも返すので、理由などの中身は入れない（SETTINGS-082） */
export interface OpenChangeRequestSummary {
  settingKey: string;
  settingLabel: string;
  status: ChangeRequestStatus;
  requestedByName: string;
  createdAt: Date;
}

export function makeSettingsQueries(deps: { store: SettingsStore & SettingChanges; requests: ChangeRequests }) {
  const { store, requests } = deps;
  return {
    /** 運行の設定と、申請できる全項目の今の値（保存されていない項目は既定値）と、項目ごとに最後に変えた人と日時（SETTINGS-100） */
    async current(): Promise<{ ops: OpsSettings; values: Record<SettingKey, string>; changes: Partial<Record<SettingKey, SettingChange>> }> {
      const [stored, changes] = await Promise.all([store.readStored(), store.readChanges()]);
      return { ops: opsSettings(stored), values: settingValues(stored), changes };
    },
    async ops(): Promise<OpsSettings> {
      return opsSettings(await store.readStored());
    },
    async activeMapId(): Promise<string> {
      return activeMapId(await store.readStored());
    },
    /** 設定「稼働時間帯」（配車が、割り当てる前に読む。SETTINGS-105） */
    async operatingHours(): Promise<OperatingHours> {
      return operatingHoursOf((await store.readStored()).hours);
    },
    /** 設定「ログインが有効な時間」[時間]（認証が、ログインのたびに読む） */
    async loginHours(): Promise<number> {
      return loginHours(await store.readStored());
    },
    async autoDispatchEnabled(): Promise<boolean> {
      return autoDispatchEnabled(await store.readStored());
    },
    /** 設定「ログの保存期間」[日]。数でなければ既定値 */
    async logRetentionDays(): Promise<number> {
      const n = Number(settingValues(await store.readStored()).logRetention);
      return Number.isInteger(n) && n > 0 ? n : Number(SETTING_ITEMS.logRetention.def);
    },
    /**
     * 管理者はすべて（変更履歴を含む）、それ以外は自分の申請だけ（SETTINGS-040）。
     * 処理中の申請を古い順に先に、そのあとに終わった申請と直接の変更の記録を新しい順に（SETTINGS-074・102）。
     * 処理中の申請は、古くても件数の上限で落とさない
     */
    async listChangeRequests(actor: Actor): Promise<ChangeRequestRecord[]> {
      const all = seesAllChangeRequests(actor.role);
      const [open, recent] = await Promise.all([requests.listOpen(), requests.list(all ? { limit: LIST_LIMIT } : { requestedBy: actor.id, limit: LIST_LIMIT })]);
      const mine = all ? open : open.filter((r) => r.requestedByUserId === actor.id);
      const ids = new Set(mine.map((r) => r.id));
      return orderChangeRequests([...mine, ...recent.filter((r) => !ids.has(r.id))]);
    },
    /** 処理中の申請の要約（だれの申請でも。古い順）。ほかの人の処理中の申請がある項目を、オペレーターにも示すため（SETTINGS-082） */
    async openSummaries(): Promise<OpenChangeRequestSummary[]> {
      return orderChangeRequests(await requests.listOpen()).map((r) => ({
        settingKey: r.settingKey,
        settingLabel: r.settingLabel,
        status: r.status,
        requestedByName: r.requestedByName,
        createdAt: r.createdAt,
      }));
    },
  };
}

export type SettingsQueries = ReturnType<typeof makeSettingsQueries>;
