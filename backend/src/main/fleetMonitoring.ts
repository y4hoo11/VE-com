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
import { fleetRepositories, PrismaFleetVehicles, PrismaVehicleLogReader } from '../fleet-monitoring/outbound/prismaFleet';
import { FleetVehicleLogWriter } from '../fleet-monitoring/outbound/fleetVehicleLog';
import { InMemoryTestOnline } from '../fleet-monitoring/outbound/inMemoryStores';
import { notifyFleetEvent } from '../fleet-monitoring/outbound/socketFleetNotifier';
import { makeFleetMqttReceivers } from '../fleet-monitoring/inbound/mqttReceivers';
import { OfflineWatcher } from '../fleet-monitoring/inbound/offlineWatcher';
import { makeFleetHttpHandlers } from '../fleet-monitoring/inbound/httpHandlers';
import { makeEventBus } from './eventBus';
import { pendingMoves, vehicleLogWriter } from './shared';
import { safety } from './safety';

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
  const telemetry = makeReceiveTelemetry({ vehicles, pendingMoves, emergency: { forgetAll: (id) => safety.latch.forgetAll(id) }, vehicleLog, events, clock });
  const disconnected = makeVehicleDisconnected({ vehicles, vehicleLog, events });
  const mapSwitch = makeReportMapSwitch({ vehicles, vehicleLog, events });
  const manage = makeManageVehicles({ uow, vehicles, testOnline, vehicleLog, events, clock });
  const queries = makeFleetQueries({ vehicles, logs: new PrismaVehicleLogReader(prisma) });

  return {
    events,
    /** 車両からの MQTT（main/server.ts がつなぐ） */
    mqttReceivers: makeFleetMqttReceivers({ telemetry, disconnected, mapSwitch, events }),
    offlineWatcher: new OfflineWatcher(makeDetectOffline({ vehicles, testOnline, vehicleLog, events, clock })),
    httpHandlers: makeFleetHttpHandlers({ queries, manage }),
    /** やりかけの移動があるか（まだ分からなければ null） */
    pendingMove: (vehicleId: string) => pendingMoves.get(vehicleId),
  };
}

export const fleetMonitoring = createFleetMonitoring();
