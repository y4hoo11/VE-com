// main/server.ts
// backend を組み立てる（起動）。app.ts（本番）と、シナリオのテスト（backend/test/support）の両方から使う。
// 業務のルールは書かない（docs/architecture.md の 11章）。各コンテキストの組み立ては main/<コンテキスト>.ts。
// ここでは、通信の土台（shared の Socket.IO のサーバー・MQTT の受信）に、各コンテキストの入口をつなぐ
import express from 'express';
import { createServer } from 'http';
import cors from 'cors';
import routes from './routes';
import { prisma } from '../shared/config/database';
import { mqttClient } from '../shared/config/mqtt';
import { socketServer } from '../shared/socketServer';
import { MqttInbox } from '../shared/mqttInbox';
import { startSystemStatus } from '../shared/systemStatus';
import { auth } from './auth';
import { map } from './map';
import { settings } from './settings';
import { dispatch } from './dispatch';
import { safety } from './safety';
import { fleetMonitoring } from './fleetMonitoring';
import { remoteOperation } from './remoteOperation';
import { log } from '../shared/log';

/** Express の app と HTTP サーバーを作り、通信と見回りを始める。listen はしない。ready は、DB に持っている地点を読み終えたら終わる */
export function startBackend() {
  const app = express();
  const httpServer = createServer(app);

  // ミドルウェア
  // X-Total-Count（ログの件数）を画面から読めるようにする
  app.use(cors({ exposedHeaders: ['X-Total-Count'] }));
  app.use(express.json());

  // ルートパス
  app.get('/', (req, res) => {
    res.send('AGV Dispatch Server is running!');
  });

  // ヘルスチェックエンドポイント (DB疎通確認)。
  // つながらないときも、例外の中身は返さない（つなぎ先などが漏れるため。docs/architecture.md の 11.3）。中身は開発者向けの記録に残す
  app.get('/api/health', async (req, res) => {
    const mqtt = () => (mqttClient.connected ? 'connected' : 'disconnected');
    try {
      await prisma.$queryRaw`SELECT 1`;
      res.json({ status: 'ok', database: 'connected', mqtt: mqtt() });
    } catch (error) {
      log.error({ event: 'DB_UNREACHABLE', msg: '状態の確認で、DB につながらなかった', err: error });
      res.status(500).json({ status: 'error', database: 'disconnected', mqtt: mqtt() });
    }
  });

  // APIルーティングの登録 (/api/...)
  app.use('/api', routes);

  // 画面（Socket.IO）：つながった画面に接続状態を知らせ、各コンテキストが画面から受ける命令をつなぐ
  startSystemStatus(mqttClient);
  socketServer.onConnection(safety.socketHandlers);
  socketServer.onConnection(remoteOperation.socketHandlers(map.activeMap));
  socketServer.init(httpServer, auth.authenticate);

  // 車両（MQTT の受信）：種類ごとに各コンテキストの入口へ（shared/mqttInbox.ts）。
  // 渡し方は入口が決める：緊急停止・経路・障害物の距離は列に入れずすぐ、定期報告は最新の1件だけ、ほかは車両ごとに1列で届いた順に
  const inbox = new MqttInbox(mqttClient);
  const fleet = fleetMonitoring.mqttReceivers;
  inbox.on('telemetry', fleet.telemetry);
  inbox.on('emergency', safety.emergencyReceiver);
  inbox.on('task', { receive: dispatch.taskProgressReceiver }); // タスクの進捗は運行管理の入口へ（列で届いた順に）
  inbox.on('path', fleet.path);
  inbox.on('online', fleet.online);
  inbox.on('clearance', fleet.clearance);
  inbox.on('map', fleet.map);
  inbox.init();
  // 車両が通信断になったら、遠隔操作がその車両の手動操縦を終える（REMOTE-064）。
  // 異常停止中は、原因（自動で戻る異常か）が分かる安全の知らせ（EmergencyReported。main/remoteOperation.ts）で確かめる。
  // 定期報告の異常停止中で確かめると、原因の知らせより先に届いたとき、自動で戻る異常でも操縦を終えてしまうため
  fleetMonitoring.events.subscribe((e) => {
    if (e.type === 'VehicleCopyChanged' && e.change.status === 'OFFLINE') remoteOperation.vehicleChanged(e.change.id);
  });
  // DB に持っている地点を読んで覚える（地点を引くのは同期なので）。読めなければ、読めるまで地点のファイルの地点を使い、5 秒ごとに読み直す（MAP-103）
  const ready = map.loadWaypoints().catch((err) => {
    log.error({ event: 'DB_UNREACHABLE', msg: '起動のとき、DB の地点を読めなかった（読めるまで 5 秒ごとに読み直す）', err });
    map.waypointReloadWatcher.start();
  });
  // 購読のあとに、使う地図を配る（シナリオのテストは、地図が届いたことで購読が済んだと判断する）
  map.startPublishing();
  // 最高速度・障害物の距離も、同じく MQTT につながるたびに送る（SETTINGS-064・108）
  settings.startPublishing();

  // 見回り
  fleetMonitoring.offlineWatcher.start();
  fleetMonitoring.logCleanupWatcher.start();
  dispatch.scheduler.start();
  dispatch.ackWatcher.start();
  remoteOperation.watcher.start();

  return { app, httpServer, ready };
}

/** 見回りを止め、HTTP・MQTT・DB の接続を閉じる（テストで backend を閉じるとき） */
export async function stopBackend() {
  fleetMonitoring.offlineWatcher.stop();
  fleetMonitoring.logCleanupWatcher.stop();
  dispatch.scheduler.stop();
  dispatch.ackWatcher.stop();
  remoteOperation.watcher.stop();
  map.waypointReloadWatcher.stop();
  await socketServer.close();
  await mqttClient.endAsync();
  await prisma.$disconnect();
}
