// shared/systemStatus.ts
// サーバーの接続状態（MQTT のブローカーにつながっているか）を画面に知らせる（ヘッダーの「接続中 / MQTT切断」とお知らせ帯）。
// どのコンテキストにも属さない。つないだ画面には今の状態を、変わったら全部の画面に知らせる（system:status）
import type { MqttClient } from 'mqtt';
import type { SystemStatusPayload } from './types';
import { socketServer } from './socketServer';

export function startSystemStatus(client: MqttClient) {
  // つながった画面に、今のサーバーの接続状態を知らせる
  socketServer.onConnection((socket) => {
    socket.emit('system:status', { mqtt: client.connected } satisfies SystemStatusPayload);
  });

  let lastConnected: boolean | null = null;
  const notifyStatus = () => {
    const connected = client.connected;
    if (connected === lastConnected) return;
    lastConnected = connected;
    socketServer.broadcast('system:status', { mqtt: connected } satisfies SystemStatusPayload);
  };
  client.on('connect', notifyStatus);
  client.on('close', notifyStatus);
  client.on('offline', notifyStatus);
}
