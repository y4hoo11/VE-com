// main/server.ts
// backend を組み立てる（起動）。app.ts（本番）と、シナリオのテスト（backend/test/support）の両方から使う。
// 業務のルールは書かない（docs/architecture.md の 11章）
import express from 'express';
import { createServer } from 'http';
import cors from 'cors';
import routes from './routes';
import { prisma } from '../shared/config/database';
import { mqttClient } from '../shared/config/mqtt';
import { socketService } from '../shared/socketService';
import { mqttService } from '../shared/mqttService';
import { heartbeatService } from '../fleet-monitoring/heartbeatService';
import { dispatch } from './dispatch';
import { manualDriveService } from '../remote-operation/manualDriveService';

/** Express の app と HTTP サーバーを作り、通信と見回りを始める。listen はしない */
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

  // ヘルスチェックエンドポイント (DB疎通確認)
  app.get('/api/health', async (req, res) => {
    try {
      await prisma.$queryRaw`SELECT 1`;
      res.json({ status: 'ok', database: 'connected', mqtt: mqttService.isConnected() ? 'connected' : 'disconnected' });
    } catch (error) {
      res.status(500).json({ status: 'error', database: 'disconnected', error });
    }
  });

  // APIルーティングの登録 (/api/...)
  app.use('/api', routes);

  // 通信サービスの初期化
  socketService.init(httpServer);
  mqttService.onTaskProgress(dispatch.taskProgressReceiver); // agv/{id}/task は運行管理の入口へ
  mqttService.init();
  heartbeatService.start();
  dispatch.scheduler.start();

  return { app, httpServer };
}

/** 見回りを止め、HTTP・MQTT・DB の接続を閉じる（テストで backend を閉じるとき） */
export async function stopBackend() {
  heartbeatService.stop();
  dispatch.scheduler.stop();
  manualDriveService.stop();
  await socketService.close();
  await mqttClient.endAsync();
  await prisma.$disconnect();
}
