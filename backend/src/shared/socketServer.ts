// shared/socketServer.ts
// 画面とのリアルタイムの通信（Socket.IO）のサーバー。コンテキストに属さない部分だけを持つ：
//   - サーバーを立てる・閉じる、つないだときのトークンの確認（確かめ方は main/ から渡す。shared から認証のコンテキストを import しないため）
//   - 画面へ知らせる口（broadcast と、人を選んで送る sendTo）。どの知らせを送るかは、各コンテキストの出口（outbound の notifier）が決める
//   - 画面から受ける命令の登録口（onConnection）。命令の中身は、各コンテキストの入口（inbound の socketHandlers）が受ける
//   - 利用者ごとの接続を切る（同じアカウントで別の端末がログインした・パスワードが変わった・削除・権限変更）
// 知らせと命令の名前・形は、前の shared/socketService.ts と同じ（frontend が使っている）
import type { Server as HttpServer } from 'http';
import { Server, type Socket } from 'socket.io';
import type { AuthUser } from './types/express';
import { log } from './log';

/** トークンを確かめて利用者を返す。使えなければ、画面に出す知らせの文（あれば）を返す */
export type Authenticate = (token: string) => Promise<{ ok: true; user: AuthUser } | { ok: false; notice?: string }>;

/** 画面がつながったときに呼ばれる。各コンテキストの入口が、その画面から受ける命令を登録する */
export type ConnectionHandler = (socket: Socket, user: AuthUser) => void;

/** 画面からの命令に返す結果（画面はこれで成功・失敗を表示する）。note は、成功したときに操作した人へ伝える補足 */
export type Ack = (result: { ok: boolean; error?: string; note?: string }) => void;

class SocketServer {
  private io: Server | null = null;
  private readonly handlers: ConnectionHandler[] = [];

  /** つながった画面ごとに呼ぶ処理を足す（init の前に登録する。登録した順に呼ぶ） */
  onConnection(handler: ConnectionHandler) {
    this.handlers.push(handler);
  }

  init(httpServer: HttpServer, authenticate: Authenticate) {
    this.io = new Server(httpServer, {
      cors: { origin: '*' },
    });

    // 接続時にトークンを確認する（フロントは io(url, { auth: { token } }) で送る）。
    // 削除されたユーザーはつながらない（画面はログイン画面に戻る）
    this.io.use((socket, next) => {
      const token = socket.handshake.auth?.token;
      if (typeof token !== 'string') return next(new Error('unauthorized'));
      authenticate(token)
        .then((result) => {
          if (!result.ok) {
            // 画面は data.notice をログインの画面に出す（ログインが切れた理由。AUTH-004・010・012）
            const err = new Error('unauthorized') as Error & { data?: { notice?: string } };
            err.data = { notice: result.notice };
            return next(err);
          }
          socket.data.user = result.user;
          next();
        })
        .catch((e) => {
          log.error({ event: 'SOCKET_AUTH_FAILED', msg: '画面の接続の認証が失敗した', err: e });
          next(new Error('auth_failed'));
        });
    });

    this.io.on('connection', (socket: Socket) => {
      const user = socket.data.user as AuthUser;
      log.info({ event: 'SOCKET_CONNECTED', msg: `画面がつながった: ${socket.id}`, userId: user.id, detail: { socketId: socket.id } });
      for (const h of this.handlers) h(socket, user);
      socket.on('disconnect', (reason) => {
        log.info({ event: 'SOCKET_DISCONNECTED', msg: `画面が切れた: ${socket.id}`, userId: user.id, detail: { socketId: socket.id, reason } });
      });
    });
  }

  /** 接続をすべて切り、HTTP サーバーも閉じる（テストで backend を閉じるとき） */
  async close() {
    const io = this.io;
    this.io = null;
    if (io) await io.close();
  }

  /** つながっている全部の画面に知らせる */
  broadcast(event: string, payload?: unknown) {
    if (!this.io) return;
    if (payload === undefined) this.io.emit(event);
    else this.io.emit(event, payload);
  }

  /** その利用者たちの画面にだけ知らせる（同じ人が複数の画面でつないでいれば、どれにも送る） */
  sendTo(userIds: readonly string[], event: string, payload: unknown) {
    if (!this.io || userIds.length === 0) return;
    const to = new Set(userIds);
    for (const s of this.io.sockets.sockets.values()) {
      if (to.has((s.data.user as AuthUser | undefined)?.id ?? '')) s.emit(event, payload);
    }
  }

  /** 回線が詰まっているときは捨ててよい知らせ（すぐ次が来るもの） */
  broadcastVolatile(event: string, payload: unknown) {
    if (this.io) this.io.volatile.emit(event, payload);
  }

  // 同じアカウントで別の端末がログインした：前の端末に知らせてから切る（画面はログイン画面に戻り、理由を出す）
  replaceSession(userId: string) {
    if (!this.io) return;
    for (const s of this.io.sockets.sockets.values()) {
      if ((s.data.user as AuthUser | undefined)?.id !== userId) continue;
      s.emit('session:replaced');
      s.disconnect(true);
    }
  }

  // そのユーザーのログインが使えなくなった（パスワードが変わった）：理由の文を知らせてから切る（画面はログイン画面に戻り、その文を出す）
  endUserSessions(userId: string, payload: { notice: string }) {
    if (!this.io) return;
    for (const s of this.io.sockets.sockets.values()) {
      if ((s.data.user as AuthUser | undefined)?.id !== userId) continue;
      s.emit('session:ended', payload);
      s.disconnect(true);
    }
  }

  // そのユーザーのリアルタイム接続を切る（削除・権限変更のあと）。
  // 画面は自動で再接続し、そのとき最新の権限で確認される。削除されていればログイン画面に戻る
  disconnectUser(userId: string) {
    if (!this.io) return;
    for (const s of this.io.sockets.sockets.values()) {
      if ((s.data.user as AuthUser | undefined)?.id === userId) s.disconnect(true);
    }
  }
}

export const socketServer = new SocketServer();
