// main/remoteOperationPause.ts
// 遠隔操作（remote-operation）のうち、一時停止の見回り（REMOTE-072・073）を組み立てる（DI）。main/remoteOperation.ts が使う。
// 手動操縦の組み立てと分けておく（業務のルールは書かない）
import { prisma } from '../shared/config/database';
import { systemClock } from '../shared/outbound/systemClock';
import { makePauseWatch } from '../remote-operation/application/pauseWatch';
import { PrismaRemoteVehicles } from '../remote-operation/outbound/prismaRemoteVehicles';
import { RemoteVehicleLogWriter } from '../remote-operation/outbound/remoteVehicleLog';
import { socketRemoteNotices } from '../remote-operation/outbound/socketRemoteNotices';
import { PauseWatcher } from '../remote-operation/inbound/pauseWatcher';
import { log } from '../remote-operation/log';
import { vehicleLogWriter } from './shared';

export const pauseWatch = makePauseWatch({
  vehicles: new PrismaRemoteVehicles(prisma),
  vehicleLog: new RemoteVehicleLogWriter(vehicleLogWriter),
  notices: socketRemoteNotices,
  clock: systemClock,
  logger: log,
});

export const pauseWatcher = new PauseWatcher(pauseWatch);
