// shared/log.ts
// どのコンテキストにも属さない通信の土台と起動（shared・main）の、開発者向けの記録の口（docs/architecture.md の 11.5）
import { loggerFor } from './outbound/logging';

export const log = loggerFor('shared');
