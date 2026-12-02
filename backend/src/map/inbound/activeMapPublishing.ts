// map/inbound/activeMapPublishing.ts
// MQTT につながるたびに、使う地図を retain で出し直す（ブローカーが再起動して retain が消えていても車両に届くように）。
// 購読（shared/mqttInbox.ts の init）より後に start する（シナリオのテストは、地図が届いたことで購読が済んだと判断する）
import type { DistributeActiveMap } from '../application/distributeActiveMap';

/** MQTT の接続（main/ が mqttClient から渡す） */
export interface MqttConnection {
  readonly connected: boolean;
  on(event: 'connect', fn: () => void): unknown;
}

export function startActiveMapPublishing(connection: MqttConnection, distribute: DistributeActiveMap) {
  const sendMap = () => void distribute.publishFromSettings();
  connection.on('connect', sendMap);
  if (connection.connected) sendMap();
}
