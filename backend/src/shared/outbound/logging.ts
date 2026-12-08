// shared/outbound/logging.ts
// 開発者向けの記録の書き先を1つだけ作る（docs/architecture.md の 11.5）。
// 口（Logger）は、コンテキストごとの log.ts（src/<コンテキスト>/log.ts・src/shared/log.ts）が1つずつ作る。
// 入口・出口は自分のコンテキストの log.ts から取り、application には main が log.ts の口を渡す。
// コンテキストの中から、ここ（loggerFor）や、ほかのコンテキストの log.ts を直接使うことは、依存のチェックで止める（dependency-cruiser.rules.cjs）
import type { LogContext, Logger } from '../application/logger';
import { LogSink } from './jsonLineLogger';

export const logSink = new LogSink();

export const loggerFor = (context: LogContext): Logger => logSink.logger(context);

/**
 * 設定「ログの保存期間」を過ぎた日の記録のファイルを消す（SETTINGS-116）。日付が替わって、その日の最初の記録を書いたときに呼ぶ（main/app.ts）。
 * 消せなくても運行は止めず、記録に残す
 */
export function makeLogFileCleanup(deps: { sink: LogSink; retentionDays: () => Promise<number>; log: Logger }) {
  return async () => {
    try {
      const days = await deps.retentionDays();
      const deleted = deps.sink.deleteOlderThan(days);
      if (deleted.length > 0) deps.log.info({ event: 'LOG_FILES_DELETED', msg: `保存期間（${days}日）を過ぎた記録のファイルを ${deleted.length} 個消した`, detail: { days, files: deleted } });
    } catch (e) {
      deps.log.error({ event: 'LOG_FILES_DELETE_FAILED', msg: '保存期間を過ぎた記録のファイルを消せなかった', err: e });
    }
  };
}
