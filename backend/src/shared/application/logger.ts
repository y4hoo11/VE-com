// shared/application/logger.ts
// 開発者向けの記録（サーバーのコンソール）のポート。技術の語のまま書いてよい。画面には返さない（docs/architecture.md の 11.4）。
// 車両の記録・タスクの履歴（DB に残し、画面で見るもの）は、これではなく各コンテキストのポートを使う
export interface Logger {
  info(message: string, ...details: unknown[]): void;
  warn(message: string, ...details: unknown[]): void;
  error(message: string, ...details: unknown[]): void;
}
