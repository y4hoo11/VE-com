// dispatch/dispatchTrigger.ts
// 【仮】ほかのコンテキストが「自動割り当てをやり直して」と頼むための窓口。今呼んでいるのは、車両の状態の変化（shared/mqttService.ts）・
// 手動操縦の終了（remote-operation/manualDriveService.ts）・設定の変更（settings/changeRequestController.ts）の3つ。
// 運行管理の中（タスクの作成・編集・再発行・進捗）は、ドメインイベント（application/events.ts）で頼む。そのコンテキストを層に分けたら消す。
// 自動割り当ての見回り（inbound/autoDispatchScheduler.ts。main/dispatch.ts で組み立てる）を直接 import すると mqttService などと循環するので、ここは何も import しない。
// 呼び忘れても、自動割り当ては数秒ごとに見回るので、そのうち拾われる（呼ぶと早くなるだけ）
type Listener = (reason: string) => void;

let listener: Listener | null = null;

export function onDispatchRequest(fn: Listener) {
  listener = fn;
}

export function requestDispatch(reason: string) {
  listener?.(reason);
}
