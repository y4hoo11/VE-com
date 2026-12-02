// shared/outbound/systemClock.ts
// 時計のポート（shared/application/clock.ts）の本物。OS の時計を読む
import type { Clock } from '../application/clock';

export const systemClock: Clock = {
  now: () => new Date(),
};
