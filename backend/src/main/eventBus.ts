// main/eventBus.ts
// コンテキストごとのドメインイベントを、購読者に配る小さな仕組み（起動が組み立てに使う）。
// publish は同じ流れの中ですぐに購読者を呼ぶ（緊急停止で手動操縦を止めるなど、待たずに伝えたいものがあるため）
export interface EventBus<E> {
  publish(events: readonly E[]): void;
  subscribe(fn: (event: E) => void): void;
}

export function makeEventBus<E>(): EventBus<E> {
  const subscribers: ((event: E) => void)[] = [];
  return {
    publish(events) {
      for (const e of events) for (const s of subscribers) s(e);
    },
    subscribe(fn) {
      subscribers.push(fn);
    },
  };
}
