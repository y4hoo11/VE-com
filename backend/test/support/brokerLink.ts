// 運行管理システムとブローカーのあいだに置く門（「運行管理システムが車両との通信網につながっていない」を作る。DISPATCH-012・034・184）。
// 門を閉じると、運行管理システムとブローカーの接続だけが切れる。ブローカーは止めず、車両の代わり（vehicles.ts）はブローカーに直接つなぐので切れない。
// 運行管理システムは、切れているあいだも 2 秒ごとにつなぎ直そうとし（shared/config/mqtt.ts）、門を開けるとつながり直す（本番で通信網が切れて戻ったときと同じ）
import net from 'node:net';
import { inject, vi } from 'vitest';
import type { FakeVehicles } from './vehicles';

export interface BrokerLink {
  /** 門を通ってブローカーにつなぐ URL（backend の MQTT_BROKER_URL に入れる） */
  readonly url: string;
  /** 切っているあいだは true */
  readonly isCut: boolean;
  /** 運行管理システムとブローカーの接続を切り、運行管理システムが切れたと気づくまで待つ */
  cut(): Promise<void>;
  /**
   * つなぎ直し、運行管理システムが車両からのメッセージを受け取れるようになるまで待つ。
   * 受け取れるようになったかは、つながり直した運行管理システムが送る「使う地図」（agv/config/map）が届いたことで確かめる
   * （運行管理システムは購読を頼んでから地図を送る。test/support/backend.ts と同じ確かめ方）
   */
  restore(vehicles: FakeVehicles): Promise<void>;
  stop(): Promise<void>;
}

/** 開いた門を立てる */
export async function startBrokerLink(): Promise<BrokerLink> {
  const target = new URL(inject('testMqttUrl'));
  const sockets = new Set<net.Socket>();
  let opened = true;
  const server = net.createServer((client) => {
    if (!opened) {
      client.destroy();
      return;
    }
    const broker = net.connect(Number(target.port), target.hostname);
    for (const s of [client, broker]) {
      sockets.add(s);
      s.on('error', () => undefined);
      s.on('close', () => {
        sockets.delete(s);
        client.destroy();
        broker.destroy();
      });
    }
    client.pipe(broker).pipe(client);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = new URL(target);
  url.hostname = '127.0.0.1';
  url.port = String((server.address() as net.AddressInfo).port);

  const close = () => {
    opened = false;
    for (const s of sockets) s.destroy();
  };
  const backendClient = async () => (await import('../../src/shared/config/mqtt')).mqttClient;

  return {
    url: url.toString(),
    get isCut() {
      return !opened;
    },
    async cut() {
      close();
      const client = await backendClient();
      await vi.waitFor(
        () => {
          if (client.connected) throw new Error('運行管理システムが、ブローカーとの接続が切れたことにまだ気づいていません');
        },
        { timeout: 5000, interval: 20 },
      );
    },
    async restore(vehicles: FakeVehicles) {
      const mapsBefore = vehicles.maps.length;
      opened = true;
      const client = await backendClient();
      await vi.waitFor(
        () => {
          if (!client.connected) throw new Error('運行管理システムが、ブローカーにまだつながり直していません');
          if (!vehicles.maps.slice(mapsBefore).some((m) => !m.retained)) throw new Error('つながり直した運行管理システムから、使う地図がまだ届いていません');
        },
        { timeout: 15000, interval: 50 },
      );
    },
    stop: () => {
      close();
      return new Promise((resolve) => server.close(() => resolve()));
    },
  };
}
