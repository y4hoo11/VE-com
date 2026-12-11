// map/outbound/mqttWaypointPublisher.ts
// 地図の地点の一覧を全車両に送る（MQTT の agv/config/waypoints/<地図名>。QoS 1・retain：あとからつながった車両も、つないだ時点で受け取る。MAP-052）。
// 中身の項目の名前は、車両の地点のファイル（edge_ai の agv_navigation/config/waypoints/<地図名>.yaml）にそろえる：
//   { mapId, revision, waypoints: [{ name, x, y, theta_deg, aliases, charger }] }
// 車両（edge_ai の mqtt_bridge → mission_manager）は地図ごとに覚え、止まってから入れ替える（MAP-053〜055）
import type { MqttClient } from 'mqtt';
import type { WaypointBook, WaypointPublisher } from '../application/ports';
import { log } from '../log';

export const waypointsTopic = (mapId: string) => `agv/config/waypoints/${mapId}`;

export const toVehicleWaypoints = (book: WaypointBook) => ({
  mapId: book.mapId,
  revision: book.revision,
  waypoints: book.waypoints.map((w) => ({ name: w.name, x: w.x, y: w.y, theta_deg: w.thetaDeg, aliases: w.aliases, charger: w.charger })),
});

export class MqttWaypointPublisher implements WaypointPublisher {
  constructor(private readonly client: MqttClient) {}

  publish(book: WaypointBook) {
    const topic = waypointsTopic(book.mapId);
    this.client.publish(topic, JSON.stringify(toVehicleWaypoints(book)), { qos: 1, retain: true });
    log.info({ event: 'WAYPOINTS_PUBLISHED', msg: `地図 ${book.mapId} の地点（${book.waypoints.length} 件）を全車両に送った（retain）`, detail: { topic, mapId: book.mapId, revision: book.revision, count: book.waypoints.length } });
  }
}
