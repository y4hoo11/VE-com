// shared/application/clock.ts
// 時計のポート。application は Date.now()・引数なしの new Date() を使わず、これで今の時刻を得る（docs/architecture.md の 11.1）。
// テストでは決まった時刻を返す偽物に差し替える
export interface Clock {
  now(): Date;
}
