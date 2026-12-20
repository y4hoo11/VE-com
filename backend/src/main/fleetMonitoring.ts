// main/fleetMonitoring.ts
// 車両の状態監視（fleet-monitoring）を組み立てる（DI）。出口の実装をポートに差し、ユースケースと入口を作る。業務のルールは書かない
import { prisma } from '../shared/config/database';
import { PrismaUnitOfWork } from '../shared/outbound/prismaUnitOfWork';
import { systemClock } from '../shared/outbound/systemClock';
import type { FleetEvent } from '../fleet-monitoring/application/events';
import { makeReceiveTelemetry } from '../fleet-monitoring/application/receiveTelemetry';
import { makeDetectOffline } from '../fleet-monitoring/application/detectOffline';
import { makeVehicleDisconnected } from '../fleet-monitoring/application/vehicleDisconnected';
import { makeReportMapSwitch } from '../fleet-monitoring/application/reportMapSwitch';
import { makeManageVehicles } from '../fleet-monitoring/application/manageVehicles';
import { makeFleetQueries } from '../fleet-monitoring/application/fleetQueries';
import { makeDeleteOldVehicleLogs } from '../fleet-monitoring/application/deleteOldVehicleLogs';
import { fleetRepositories, PrismaFleetVehicles, PrismaVehicleLogCleaner, PrismaVehicleLogReader } from '../fleet-monitoring/outbound/prismaFleet';
import { FleetVehicleLogWriter } from '../fleet-monitoring/outbound/fleetVehicleLog';
import { InMemoryTestOnline } from '../fleet-monitoring/outbound/inMemoryStores';
import { notifyFleetEvent } from '../fleet-monitoring/outbound/socketFleetNotifier';
import { makeFleetMqttReceivers } from '../fleet-monitoring/inbound/mqttReceivers';
import { OfflineWatcher } from '../fleet-monitoring/inbound/offlineWatcher';
import { VehicleLogCleanupWatcher } from '../fleet-monitoring/inbound/vehicleLogCleanupWatcher';
import { log } from '../fleet-monitoring/log';
import { makeFleetHttpHandlers } from '../fleet-monitoring/inbound/httpHandlers';
import { makeEventBus } from './eventBus';
import { pausedVehicles, pendingMoves, vehicleLogWriter } from './shared';
import { safety } from './safety';
import { settings } from './settings';

function createFleetMonitoring() {
  // ---- 出口 ----
  const uow = new PrismaUnitOfWork(prisma, fleetRepositories);
  const vehicles = new PrismaFleetVehicles(prisma);
  const vehicleLog = new FleetVehicleLogWriter(vehicleLogWriter);
  const testOnline = new InMemoryTestOnline();
  const clock = systemClock;

  // ---- イベント：画面に知らせる（＋ main/dispatch.ts が、車両の状態が変わったら自動割り当てをやり直す） ----
  const events = makeEventBus<FleetEvent>();
  events.subscribe(notifyFleetEvent);

  // ---- ユースケース ----
  const telemetry = makeReceiveTelemetry({ vehicles, pendingMoves, paused: pausedVehicles, emergency: { forgetRecovered: (id) => safety.latch.forgetRecovered(id), hasLatched: (id) => safety.latch.hasLatched(id), stoppedReported: (id) => safety.stoppedReported(id) }, vehicleLog, events, clock });
  const disconnected = makeVehicleDisconnected({ vehicles, vehicleLog, events });
  const mapSwitch = makeReportMapSwitch({ vehicles, vehicleLog, events, logger: log });
  const manage = makeManageVehicles({ uow, vehicles, testOnline, vehicleLog, events, clock });
  const queries = makeFleetQueries({ vehicles, logs: new PrismaVehicleLogReader(prisma) });
  // 設定「ログの保存期間」を過ぎた車両の記録を消す（SETTINGS-103）
  const deleteOldLogs = makeDeleteOldVehicleLogs({ logs: new PrismaVehicleLogCleaner(prisma), retentionDays: () => settings.queries.logRetentionDays(), clock, logger: log });

  return {
    events,
    /** 車両からの MQTT（main/server.ts がつなぐ） */
    mqttReceivers: makeFleetMqttReceivers({ telemetry, disconnected, mapSwitch, events }),
    /** 古い車両の記録を消す見回り（日付が替わった直後に1日1回。main/server.ts が始める） */
    logCleanupWatcher: new VehicleLogCleanupWatcher(deleteOldLogs, () => clock.now()),
    /** 古い車両の記録を今すぐ消す（シナリオのテストが「見回りが走る」に使う） */
    deleteOldLogs,
    offlineWatcher: new OfflineWatcher(makeDetectOffline({ vehicles, testOnline, vehicleLog, events, clock })),
    httpHandlers: makeFleetHttpHandlers({ queries, manage }),
    /** やりかけの移動があるか（まだ分からなければ null） */
    pendingMove: (vehicleId: string) => pendingMoves.get(vehicleId),
  };
}

export const fleetMonitoring = createFleetMonitoring();
