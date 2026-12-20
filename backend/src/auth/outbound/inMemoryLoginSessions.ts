// auth/outbound/inMemoryLoginSessions.ts（前は auth/loginSessions.ts）
// 1 つのアカウントで同時にログインできるのは 1 端末だけにする（後からログインした方が有効）。
//
// ログインのたびに「ログインの番号（sid）」を作ってトークンに入れ、ユーザーごとに最新の番号だけを覚える。
// 古い番号のトークン（前の端末）は、API でも Socket.IO でも使えなくなる。
//
// パスワードが変わったら、それより前のログインを使えなくする（AUTH-030・040）。
// 変わったあとに始まったログインの番号を覚えておき、それに入っていない番号は「パスワードが変わる前のログイン」として断る
//
// 覚えておくのはサーバーのメモリだけ（DB は変えない）。サーバーを再起動すると忘れるので、
// 再起動の前のトークンは「覚えていない」として断り、全員にログインし直してもらう（AUTH-012。2026-12-04 に決めた）
import { randomUUID } from 'node:crypto';
import type { LoginSessions, SessionState } from '../application/ports';

export class InMemoryLoginSessions implements LoginSessions {
  /** ユーザーID → いま有効なログインの番号（null は、パスワードを設定し直されて、有効なログインが無い） */
  private readonly current = new Map<string, string | null>();
  /** ユーザーID → パスワードが変わったあとのログインの番号（パスワードを変えた端末のログインも入れる）。パスワードが変わったことのある利用者だけ持つ */
  private readonly sinceChange = new Map<string, Set<string>>();

  start(userId: string) {
    const sid = randomUUID();
    this.current.set(userId, sid);
    this.sinceChange.get(userId)?.add(sid);
    return sid;
  }

  check(userId: string, sid: string | undefined): SessionState {
    if (!this.current.has(userId)) return 'unknown';
    if (sid !== undefined && this.current.get(userId) === sid) return 'current';
    const since = this.sinceChange.get(userId);
    if (since && !(sid !== undefined && since.has(sid))) return 'passwordChanged';
    return 'replaced';
  }

  passwordChanged(userId: string, opts: { keepCurrent: boolean }) {
    const cur = this.current.get(userId);
    if (opts.keepCurrent && cur) {
      this.sinceChange.set(userId, new Set([cur]));
      return;
    }
    this.sinceChange.set(userId, new Set());
    this.current.set(userId, null);
  }
}
