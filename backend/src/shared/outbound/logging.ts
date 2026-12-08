// shared/outbound/logging.ts
// 開発者向けの記録の書き先を1つだけ作る（docs/architecture.md の 11.5）。
// application にはポート（Logger）を main から渡す。入口・出口・通信の土台は、ここから自分のコンテキストの口を取る
import type { LogContext, LogEntry, Logger } from '../application/logger';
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

/** 文の終わりの「:」を取る（前の console の書き方の名残） */
const trimColon = (msg: string) => msg.replace(/[:：]\s*$/, '');

/** API の処理が思わぬ失敗で終わったとき（500 を返すとき）の記録。どの API かと、ログインしている利用者を添える（問い合わせの値は書かない） */
export function httpFailure(msg: string, err: unknown, req?: { method: string; originalUrl: string; user?: { id: string } }): LogEntry {
  return {
    event: 'HTTP_REQUEST_FAILED',
    msg: trimColon(msg),
    err,
    ...(req?.user ? { userId: req.user.id } : {}),
    ...(req ? { detail: { method: req.method, path: req.originalUrl.split('?')[0] } } : {}),
  };
}

/** 画面からの命令（Socket.IO）の処理が思わぬ失敗で終わったときの記録 */
export function socketFailure(msg: string, err: unknown, user: { id: string }, vehicleId?: string): LogEntry {
  return { event: 'SOCKET_REQUEST_FAILED', msg: trimColon(msg), err, userId: user.id, ...(vehicleId ? { vehicleId } : {}) };
}

/** つなぎ先の URL から、利用者名とパスワードを外す（記録に書くため） */
export function redactUrl(url: string): string {
  try {
    const u = new URL(url);
    u.username = '';
    u.password = '';
    return u.toString();
  } catch {
    return '(読めない URL)';
  }
}
