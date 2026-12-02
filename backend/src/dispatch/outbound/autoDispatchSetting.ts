// dispatch/outbound/autoDispatchSetting.ts
// 設定「自動割り当て」の DB のキー（system_settings）と、一度も保存していないときの値。
// 設定と承認（settings/changeRequestController.ts の設定項目の一覧）も読むので、何も import しない（循環しないように）
export const AUTO_DISPATCH_KEY = 'dispatch.auto_enabled'; // 値は ON / OFF
export const AUTO_DISPATCH_DEFAULT = 'OFF';
