// shared/application/logger.ts
// 開発者向けの記録のポート。技術の語のまま書いてよい。画面には返さない（docs/architecture.md の 11.4・11.5）。
// 車両の記録・タスクの履歴（DB に残し、画面で見るもの）は、これではなく各コンテキストのポートを使う。
// どのコンテキストが書いたか（context）は、main が口を作るときに付ける（書く側では書かない）
import type { LogEvent } from './logEvents';

/** 記録を書くコンテキスト（docs/architecture.md の 10章）。shared は、どのコンテキストにも属さない通信の土台と起動 */
export type LogContext = 'auth' | 'dispatch' | 'fleet-monitoring' | 'map' | 'remote-operation' | 'safety' | 'settings' | 'shared';

export interface LogEntry {
  /** 出来事の種類（logEvents.ts の一覧から選ぶ。車両の記録にも残す出来事は、車両の記録と同じコード） */
  event: LogEvent;
  /** 何が起きたかを日本語で1文。技術の語のままでよい */
  msg: string;
  vehicleId?: string;
  taskId?: string;
  userId?: string;
  /** 例外（名前・文・スタックにして書く） */
  err?: unknown;
  /** そのほかの値。パスワード・鍵・トークン・ログインの要求の中身は入れない */
  detail?: Record<string, unknown>;
}

export interface Logger {
  /** 状態が変わった・起動した・止まった */
  info(entry: LogEntry): void;
  /** 運行管理システムが受け流したが、続くなら人が見る */
  warn(entry: LogEntry): void;
  /** 人が手を入れないと直らない */
  error(entry: LogEntry): void;
}
