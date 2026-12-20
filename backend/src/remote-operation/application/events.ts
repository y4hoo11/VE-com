// remote-operation/application/events.ts
// 遠隔操作のドメインイベント。購読者は main/dispatch.ts（操縦が終わったら、車両が空いたかもしれないので自動割り当てをやり直す）と、
// main/remoteOperation.ts（一時停止・再開を送ったら、一時停止の見回りが覚える。REMOTE-072・073）。
// 前は dispatch/dispatchTrigger.ts の requestDispatch を直接呼んでいた
export type RemoteOperationEvent =
  /** 手動操縦が終わった（やめた・画面が切れた・緊急停止・操作が無かった・操縦できない状態になった） */
  | { type: 'ManualDriveEnded'; vehicleId: string }
  /** 一時停止を送った */
  | { type: 'PauseSent'; vehicleId: string }
  /** 再開を送った */
  | { type: 'ResumeSent'; vehicleId: string };

export interface RemoteOperationEventPublisher {
  publish(events: readonly RemoteOperationEvent[]): void;
}
