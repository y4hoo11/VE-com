// shared/outbound/consoleLogger.ts
// 開発者向けの記録のポート（shared/application/logger.ts）の本物。サーバーのコンソールに書く
import type { Logger } from '../application/logger';

export const consoleLogger: Logger = {
  info: (message, ...details) => console.log(message, ...details),
  warn: (message, ...details) => console.warn(message, ...details),
  error: (message, ...details) => console.error(message, ...details),
};
