// main/map.ts
// 地図（map）を組み立てる（DI）。出口の実装をポートに差し、ユースケースと入口を作る。業務のルールは書かない（docs/architecture.md の 11・12章）。
// 使う地図は設定と承認が持つので、main/settings.ts の問い合わせ口を関数で渡し、設定で地図が変わったら（ActiveMapChanged）全車両に配る
import { mqttClient } from '../shared/config/mqtt';
import { prisma } from '../shared/config/database';
import { socketServer } from '../shared/socketServer';
import { log as mapLog } from '../map/log';
import { makeWaypointQueries } from '../map/application/waypointQueries';
import { makeDistributeActiveMap } from '../map/application/distributeActiveMap';
import { DEFAULT_WAYPOINTS_DIR, YamlWaypointFiles } from '../map/outbound/yamlWaypointFiles';
import { MqttMapPublisher } from '../map/outbound/mqttMapPublisher';
import { socketMapAdminNotices } from '../map/outbound/socketMapAdminNotices';
import { startActiveMapPublishing } from '../map/inbound/activeMapPublishing';
import { makeMarkerEditing } from '../map/application/markerEditing';
import { PrismaMarkerStore } from '../map/outbound/prismaMarkerStore';
import { DEFAULT_MAPS_DIR, FileMapGrids } from '../map/outbound/fileMapGrids';
import { MqttMarkerPublisher } from '../map/outbound/mqttMarkerPublisher';
import { makeMarkerHttpHandlers } from '../map/inbound/markerHttpHandlers';
import { makeWaypointEditing } from '../map/application/waypointEditing';
import type { OpenTaskLocations } from '../map/application/ports';
import { PrismaWaypointStore } from '../map/outbound/prismaWaypointStore';
import { MqttWaypointPublisher } from '../map/outbound/mqttWaypointPublisher';
import { makeWaypointHttpHandlers } from '../map/inbound/waypointHttpHandlers';
import { WaypointReloadWatcher } from '../map/inbound/waypointReloadWatcher';
import { settings } from './settings';

function createMap() {
  // ---- 出口 ----
  const waypointFiles = new YamlWaypointFiles(process.env.WAYPOINTS_DIR || DEFAULT_WAYPOINTS_DIR);
  const publisher = new MqttMapPublisher(mqttClient);
  const grids = new FileMapGrids(process.env.MAPS_DIR || DEFAULT_MAPS_DIR);
  const markers = makeMarkerEditing({
    store: new PrismaMarkerStore(prisma),
    grids,
    publisher: new MqttMarkerPublisher(mqttClient),
    // 全員の画面に知らせる。画面は、直した人を除いて知らせを出し、どの画面も地図の表示を切り替える（MAP-062）
    notifier: { changed: (e) => socketServer.broadcast('markers:changed', e) },
  });

  // ---- ユースケース ----
  const distribute = makeDistributeActiveMap({ setting: { activeMapId: () => settings.queries.activeMapId() }, publisher, logger: mapLog, notices: socketMapAdminNotices });

  // 設定で使う地図が変わったら、全車両の地図を切り替える
  settings.events.subscribe((e) => {
    if (e.type === 'ActiveMapChanged') distribute.publish(e.mapId);
  });

  // 未完了のタスクは運行管理が持つ。運行管理は地図を使って組み立てるので、あとから main/dispatch.ts が差す（useOpenTasks）
  let openTasks: OpenTaskLocations = { list: async () => [] };
  const waypointEditing = makeWaypointEditing({
    store: new PrismaWaypointStore(prisma),
    files: waypointFiles,
    grids,
    publisher: new MqttWaypointPublisher(mqttClient),
    // 全員の画面に知らせる。画面は、直した人を除いて知らせを出し、どの画面も地図の表示を切り替える（MAP-043）
    notifier: { changed: (e) => socketServer.broadcast('waypoints:changed', e) },
    activeMapId: () => settings.queries.activeMapId(),
    openTasks: { list: () => openTasks.list() },
  });

  const waypoints = makeWaypointQueries(waypointEditing.source);

  return {
    /** 地点名 → 座標（運行管理の自動割り当てが使う） */
    waypoints,
    /** 使用する地図と、その地図に地点があるか（遠隔操作が、地点へ移動を送る前に確かめる。REMOTE-079） */
    activeMap: {
      activeMapId: () => settings.queries.activeMapId(),
      hasWaypoint: (mapId: string, name: string) => waypoints.find(mapId, name) !== null,
    },
    /** MQTT につながるたびに、使う地図を配る（main/server.ts が、MQTT の購読のあとに呼ぶ） */
    startPublishing: () => {
      startActiveMapPublishing(mqttClient, distribute);
      // つながるたびに、すべての地図のマーカーの位置を送り直す（ブローカーが再起動して retain が消えていても届くように。MAP-073）
      const sendMarkers = () => {
        void markers.publishAll().catch((err) => mapLog.error({ event: 'MQTT_MESSAGE_FAILED', msg: 'マーカーの位置を送れなかった', err }));
        // 地点も同じ（DB に持っている地図だけ。MAP-052）
        waypointEditing.publishAll();
      };
      mqttClient.on('connect', sendMarkers);
      if (mqttClient.connected) sendMarkers();
    },
    /** マーカーの位置の HTTP の入口（main/routes.ts） */
    markerHttpHandlers: makeMarkerHttpHandlers(markers),
    /** 地点の HTTP の入口（main/routes.ts） */
    waypointHttpHandlers: makeWaypointHttpHandlers(waypointEditing),
    /** DB に持っている地点を読んで覚える（main/server.ts が、受け付けを始める前に呼ぶ） */
    loadWaypoints: () => waypointEditing.load(),
    /** 起動のときに DB の地点を読めなかったら、読めるまで読み直す見回り（main/server.ts が始め、止める。MAP-103） */
    waypointReloadWatcher: new WaypointReloadWatcher(waypointEditing),
    /** 未完了のタスクの出発地・目的地を読む口を差す（main/dispatch.ts。MAP-047） */
    useOpenTasks: (source: OpenTaskLocations) => {
      openTasks = source;
    },
    /** 今の設定（無ければ既定の地図）をもう一度配る（シナリオのテストの起動待ちが、地図が届かないときに使う） */
    publishFromSettings: () => distribute.publishFromSettings(),
  };
}

export const map = createMap();
