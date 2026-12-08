// settings/outbound/socketSettingsNotifier.ts
// 設定と承認のイベント → 画面への知らせ（Socket.IO）。全員に送るもの（broadcast）と、人を選んで送るもの（sendTo）がある。地図の配信と自動割り当てのやり直しは、ほかのコンテキストが購読する（main/map.ts・main/dispatch.ts）
import type { SettingsEvent } from '../application/events';

export function makeSocketSettingsNotifier(
  broadcast: (event: string, payload?: unknown) => void,
  sendTo: (userIds: readonly string[], event: string, payload: unknown) => void,
) {
  return (e: SettingsEvent) => {
    switch (e.type) {
      case 'SettingsChanged':
        broadcast('settings:changed', { ops: e.ops, values: e.values });
        return;
      case 'ChangeRequestsChanged':
        broadcast('change-requests:changed');
        return;
      case 'ActiveMapChanged':
        return; // 画面には知らせない（車両に配るのは地図のコンテキスト）
      case 'ReviewRequested':
        sendTo(e.to, 'change-requests:review-requested', { requestId: e.requestId, settingLabel: e.settingLabel, rank: e.rank, requestedByName: e.requestedByName });
        return;
      case 'ApplyRequested':
        sendTo(e.to, 'change-requests:apply-requested', { requestId: e.requestId, settingKey: e.settingKey, settingLabel: e.settingLabel, requestedValue: e.requestedValue });
        return;
      case 'NoticesCreated':
        for (const n of e.notices) sendTo([n.userId], 'notices:new', n.notice);
        return;
    }
  };
}
