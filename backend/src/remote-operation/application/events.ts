// remote-operation/application/events.ts
// 遠隔操作のドメインイベント。購読者は main/dispatch.ts（操縦が終わったら、車両が空いたかもしれないので自動割り当てをやり直す）。
// 前は dispatch/dispatchTrigger.ts の requestDispatch を直接呼んでいた
export type RemoteOperationEvent =
  /** 手動操縦が終わった（やめた・画面が切れた・緊急停止・操作が無かった・操縦できない状態になった） */
  { type: 'ManualDriveEnded'; vehicleId: string };

export interface RemoteOperationEventPublisher {
  publish(events: readonly RemoteOperationEvent[]): void;
}
