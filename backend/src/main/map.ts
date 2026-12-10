// main/map.ts
// 地図（map）を組み立てる（DI）。出口の実装をポートに差し、ユースケースと入口を作る。業務のルールは書かない（docs/architecture.md の 11・12章）。
// 使う地図は設定と承認が持つので、main/settings.ts の問い合わせ口を関数で渡し、設定で地図が変わったら（ActiveMapChanged）全車両に配る
import { mqttClient } from '../shared/config/mqtt';
import { log as mapLog } from '../map/log';
import { makeWaypointQueries } from '../map/application/waypointQueries';
import { makeDistributeActiveMap } from '../map/application/distributeActiveMap';
import { DEFAULT_WAYPOINTS_DIR, YamlWaypointFiles } from '../map/outbound/yamlWaypointFiles';
import { MqttMapPublisher } from '../map/outbound/mqttMapPublisher';
import { startActiveMapPublishing } from '../map/inbound/activeMapPublishing';
import { settings } from './settings';

function createMap() {
  // ---- 出口 ----
  const waypointFiles = new YamlWaypointFiles(process.env.WAYPOINTS_DIR || DEFAULT_WAYPOINTS_DIR);
  const publisher = new MqttMapPublisher(mqttClient);

  // ---- ユースケース ----
  const distribute = makeDistributeActiveMap({ setting: { activeMapId: () => settings.queries.activeMapId() }, publisher, logger: mapLog });

  // 設定で使う地図が変わったら、全車両の地図を切り替える
  settings.events.subscribe((e) => {
    if (e.type === 'ActiveMapChanged') distribute.publish(e.mapId);
  });

  const waypoints = makeWaypointQueries(waypointFiles);

  return {
    /** 地点名 → 座標（運行管理の自動割り当てが使う） */
    waypoints,
    /** 使用する地図と、その地図に地点があるか（遠隔操作が、地点へ移動を送る前に確かめる。REMOTE-079） */
    activeMap: {
      activeMapId: () => settings.queries.activeMapId(),
      hasWaypoint: (mapId: string, name: string) => waypoints.find(mapId, name) !== null,
    },
    /** MQTT につながるたびに、使う地図を配る（main/server.ts が、MQTT の購読のあとに呼ぶ） */
    startPublishing: () => startActiveMapPublishing(mqttClient, distribute),
    /** 今の設定（無ければ既定の地図）をもう一度配る（シナリオのテストの起動待ちが、地図が届かないときに使う） */
    publishFromSettings: () => distribute.publishFromSettings(),
  };
}

export const map = createMap();
