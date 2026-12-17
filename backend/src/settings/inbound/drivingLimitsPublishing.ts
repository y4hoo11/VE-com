// settings/inbound/drivingLimitsPublishing.ts
// MQTT につながるたびに、走行の設定（最高速度・障害物の距離）を retain で出し直す（ブローカーが再起動して retain が消えていても車両に届くように）
import type { DistributeDrivingLimits } from '../application/distributeDrivingLimits';

/** MQTT の接続（main/ が mqttClient から渡す） */
export interface MqttConnection {
  readonly connected: boolean;
  on(event: 'connect', fn: () => void): unknown;
}

export function startDrivingLimitsPublishing(connection: MqttConnection, distribute: DistributeDrivingLimits) {
  const send = () => void distribute.publishFromSettings();
  connection.on('connect', send);
  if (connection.connected) send();
}
