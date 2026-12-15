// テスト用の DB の手前に置く門。閉じているあいだは DB につながらず、開けるとつながる（DB を運行管理システムより後に起動したときを再現する）。
// 本物の DB は止めないので、testDb()（門を通らない）はいつでも使える
import net from 'node:net';
import { inject } from 'vitest';

export interface DbGate {
  /** 門を通って DB につなぐ URL（backend の DATABASE_URL に入れる） */
  url: string;
  open(): void;
  /** 新しい接続を断り、今の接続も切る */
  close(): void;
  stop(): Promise<void>;
}

/** 閉じた門を立てる */
export async function startDbGate(): Promise<DbGate> {
  const target = new URL(inject('testDatabaseUrl'));
  const sockets = new Set<net.Socket>();
  let opened = false;
  const server = net.createServer((client) => {
    if (!opened) {
      client.destroy();
      return;
    }
    const db = net.connect(Number(target.port), target.hostname);
    for (const s of [client, db]) {
      sockets.add(s);
      s.on('error', () => undefined);
      s.on('close', () => {
        sockets.delete(s);
        client.destroy();
        db.destroy();
      });
    }
    client.pipe(db).pipe(client);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = new URL(target);
  url.hostname = '127.0.0.1';
  url.port = String((server.address() as net.AddressInfo).port);
  const close = () => {
    opened = false;
    for (const s of sockets) s.destroy();
  };
  return {
    url: url.toString(),
    open: () => {
      opened = true;
    },
    close,
    stop: () => {
      close();
      return new Promise((resolve) => server.close(() => resolve()));
    },
  };
}
