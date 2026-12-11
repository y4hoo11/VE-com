// 画面の代わりに、backend の Socket.IO につなぐ（frontend と同じく、ログインのトークンを auth に入れる）。
//   - 画面からの命令（manual_emergency_stop・manual_drive_start など）を送り、返事（ack）を受け取る
//   - backend が画面へ送る知らせ（task:progress・tasks:changed など）を、届いた順に捕まえる
// 命令と知らせの名前と形は 各コンテキストの inbound/socketHandlers.ts と outbound の notifier に合わせる
import { io, type Socket } from 'socket.io-client';
import { vi } from 'vitest';

export interface ScreenEvent {
  name: string;
  payload: unknown;
}

/** 画面からの命令への返事（shared/socketServer.ts の Ack） */
export interface ScreenAck {
  ok: boolean;
  error?: string;
  note?: string;
}

export class Screen {
  /** backend から届いた知らせ（届いた順） */
  readonly events: ScreenEvent[] = [];

  private constructor(private readonly socket: Socket) {}

  static async connect(baseUrl: string, token: string): Promise<Screen> {
    const socket = io(baseUrl, { auth: { token }, transports: ['websocket'], reconnection: false, forceNew: true, autoConnect: false });
    const screen = new Screen(socket);
    // つないだ直後の知らせ（system:status）も取りこぼさないよう、つなぐ前に聞き始める
    socket.onAny((name: string, payload: unknown) => void screen.events.push({ name, payload }));
    await new Promise<void>((resolve, reject) => {
      socket.once('connect', () => resolve());
      socket.once('connect_error', (e) => reject(new Error(`画面としてつなげませんでした: ${e.message}`)));
      socket.connect();
    });
    return screen;
  }

  /**
   * つなごうとして断られることを確かめる。断られた理由（data。ログインが切れた理由の notice など）を返す。
   * つながってしまったら、切ってから落とす
   */
  static async refused(baseUrl: string, token: string): Promise<{ message: string; data?: { notice?: string } }> {
    const socket = io(baseUrl, { auth: { token }, transports: ['websocket'], reconnection: false, forceNew: true, autoConnect: false });
    try {
      return await new Promise((resolve, reject) => {
        socket.once('connect', () => reject(new Error('画面としてつながってしまいました')));
        socket.once('connect_error', (e: Error & { data?: { notice?: string } }) => resolve({ message: e.message, data: e.data }));
        socket.connect();
      });
    } finally {
      socket.disconnect();
    }
  }

  /** 今つながっているか（運行管理システムから切られたら false） */
  get connected() {
    return this.socket.connected;
  }

  /** 画面からの命令を送り、返事を待つ。例：emit('manual_emergency_stop', { vehicleId: 'A' }) */
  emit(event: string, data: unknown): Promise<ScreenAck> {
    return this.socket.timeout(5000).emitWithAck(event, data);
  }

  /** その名前の知らせの中身（届いた順） */
  eventsNamed<T = unknown>(name: string): T[] {
    return this.events.filter((e) => e.name === name).map((e) => e.payload as T);
  }

  /** 条件に合う知らせが届くまで待って、それを返す */
  async waitForEvent<T = unknown>(name: string, match: (payload: T) => boolean = () => true, timeout = 5000): Promise<T> {
    return vi.waitFor(
      () => {
        // 中身の無い知らせ（vehicles:changed など）もあるので、知らせそのものを探してから中身を返す
        const found = this.events.find((e) => e.name === name && match(e.payload as T));
        if (found === undefined) throw new Error(`画面に知らせ ${name} が届いていません`);
        return found.payload as T;
      },
      { timeout, interval: 20 },
    );
  }

  close() {
    this.socket.disconnect();
  }
}
