// map/outbound/mqttMapPublisher.ts
// 使う地図を全車両に送る（MQTT の agv/config/map。QoS 1・retain：あとから起動した車両も、つないだ時点で受け取る）
import type { MqttClient } from 'mqtt';
import type { ActiveMapPublisher } from '../application/ports';
import { loggerFor } from '../../shared/outbound/logging';

const log = loggerFor('map');

export const MAP_TOPIC = 'agv/config/map';

export class MqttMapPublisher implements ActiveMapPublisher {
  constructor(private readonly client: MqttClient) {}

  publish(mapId: string) {
    this.client.publish(MAP_TOPIC, JSON.stringify({ mapId }), { qos: 1, retain: true });
    log.info({ event: 'MAP_PUBLISHED', msg: `使う地図 ${mapId} を全車両に配った（retain）`, detail: { topic: MAP_TOPIC, mapId } });
  }
}
