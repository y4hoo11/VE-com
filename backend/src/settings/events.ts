// settings/events.ts
// 設定と承認のドメインイベント。設定と承認はまだ層に分けていないので、controller が publish し、main/ が購読者をつなぐ。
// 前は dispatch/dispatchTrigger.ts の requestDispatch を直接呼んでいた（運行管理を import しないため、起きた事実だけを知らせる）
export type SettingsEvent =
  /** 設定の値が変わった（自動割り当ての ON/OFF・電池のしきい値・地図などが変わったかもしれない） */
  { type: 'SettingsChanged' };

type Subscriber = (event: SettingsEvent) => void;
const subscribers: Subscriber[] = [];

export const settingsEvents = {
  subscribe(fn: Subscriber) {
    subscribers.push(fn);
  },
  publish(event: SettingsEvent) {
    for (const s of subscribers) s(event);
  },
};
