// map/outbound/mqttMarkerPublisher.ts
// 地図のマーカーの位置の一覧を全車両に送る（MQTT の agv/config/markers/<地図名>。QoS 1・retain：あとからつながった車両も、つないだ時点で受け取る。MAP-073）。
// 中身の項目の名前は、車両のマーカーの位置のファイル（edge_ai の agv_vision/config/markers/<地図名>.yaml）にそろえる：
//   { mapId, revision, markers: [{ id, mount: wall|floor, x, y, z（壁だけ）, facing_deg（壁）/ rotation_deg（床） }] }
import type { MqttClient } from 'mqtt';
import type { MarkerBook, MarkerPublisher } from '../application/ports';
import { log } from '../log';

export const markersTopic = (mapId: string) => `agv/config/markers/${mapId}`;

export function toVehicleMarkers(book: MarkerBook) {
  return {
    mapId: book.mapId,
    revision: book.revision,
    markers: book.markers.map((m) =>
      m.mount === 'wall' ? { id: m.id, mount: 'wall', x: m.x, y: m.y, z: m.heightM, facing_deg: m.yawDeg } : { id: m.id, mount: 'floor', x: m.x, y: m.y, rotation_deg: m.yawDeg },
    ),
  };
}

export class MqttMarkerPublisher implements MarkerPublisher {
  constructor(private readonly client: MqttClient) {}

  publish(book: MarkerBook) {
    const topic = markersTopic(book.mapId);
    this.client.publish(topic, JSON.stringify(toVehicleMarkers(book)), { qos: 1, retain: true });
    log.info({ event: 'MARKERS_PUBLISHED', msg: `地図 ${book.mapId} のマーカーの位置（${book.markers.length} 個）を全車両に送った（retain）`, detail: { topic, mapId: book.mapId, revision: book.revision, count: book.markers.length } });
  }
}
