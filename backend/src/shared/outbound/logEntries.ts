// shared/outbound/logEntries.ts
// 開発者向けの記録（docs/architecture.md の 11.5）の中身を作る関数。入口・出口で、同じ形の記録を書くために使う。
// 口（Logger）は、自分のコンテキストの log.ts から取る
import type { LogEntry } from '../application/logger';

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
