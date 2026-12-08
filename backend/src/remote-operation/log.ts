// remote-operation/log.ts
// remote-operation の開発者向けの記録の口（docs/architecture.md の 11.5）。remote-operation の入口・出口はここから取り、application には main がこれを渡す。
// ほかのコンテキストから、これを import しない（依存のチェックで止める。dependency-cruiser.rules.cjs）
import { loggerFor } from '../shared/outbound/logging';

export const log = loggerFor('remote-operation');
