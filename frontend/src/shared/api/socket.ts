// socket.ts
// バックエンドとのリアルタイム通信（Socket.IO）。接続はアプリ全体で1本だけ使う
import { io, Socket } from 'socket.io-client';
import { AUTH_CONFIG } from '../config/Auth';
import { API_ORIGIN, endSession } from './api';
import { demoAck, isDemo } from './demo'; // 【仮】デモモード

export const socket: Socket = io(API_ORIGIN, {
  autoConnect: false, // ログインしてから AuthContext が接続する
  // 接続・再接続のたびに最新のトークンを送る
  auth: (cb) => cb({ token: sessionStorage.getItem(AUTH_CONFIG.tokenKey) }),
});

// ログインが無効でつながらないときは、理由の文（あれば）を残してログイン画面に戻す（AUTH-004・010・012・030・040）
socket.on('connect_error', (err) => {
  if (err.message === 'unauthorized') {
    const notice = (err as Error & { data?: { notice?: unknown } }).data?.notice;
    endSession(typeof notice === 'string' ? notice : undefined);
  }
});

// サーバー側から切られたとき（権限が変わったときなど）は自動では再接続されないので、つなぎ直す。
// 削除されたユーザーなら、つなぎ直しが unauthorized になってログイン画面に戻る
socket.on('disconnect', (reason) => {
  if (reason === 'io server disconnect') socket.connect();
});

// 同じアカウントで別の端末からログインされた（後からログインした方が有効）。
// 理由をログイン画面に出せるように残してから、ログイン画面に戻す
socket.on('session:replaced', () => endSession('別の端末でログインされたため、この端末はログアウトしました'));

// ログインが使えなくなった（管理者がパスワードを設定し直した。AUTH-040）。運行管理システムが送る理由の文を残してから、ログイン画面に戻す
socket.on('session:ended', (payload?: { notice?: unknown }) => endSession(typeof payload?.notice === 'string' ? payload.notice : undefined));

// サーバーから返ってくる処理結果（note は、成功したときの補足）
export type SocketAck = { ok: boolean; error?: string; note?: string };

/** 返事を待つ時間 [ms]（SAFETY-053） */
const ACK_TIMEOUT_MS = 5000;

/**
 * サーバーにイベントを送り、結果を待つ（5秒で返事がなければ失敗扱い）
 * 例: const res = await emitWithAck('manual_emergency_stop', { vehicleId: 'AGV-01' });
 * onLateAck を渡すと、5秒を過ぎて届いた返事も受け取る（失敗扱いで返したあとに呼ばれる。SAFETY-059）
 */
export const emitWithAck = (event: string, data: unknown, opts?: { onLateAck?: (res: SocketAck) => void }): Promise<SocketAck> =>
  new Promise((resolve) => {
    // 【仮】デモ中は緊急停止なども実機へ送らない
    if (isDemo()) {
      resolve(demoAck(event, data));
      return;
    }
    if (!socket.connected) {
      resolve({ ok: false, error: '運行管理システムとのリアルタイム接続が切れています' });
      return;
    }
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      resolve({ ok: false, error: '運行管理システムから応答がありません' });
    }, ACK_TIMEOUT_MS);
    socket.emit(event, data, (res: SocketAck) => {
      if (!timedOut) {
        clearTimeout(timer);
        resolve(res);
      } else opts?.onLateAck?.(res);
    });
  });
