// main/dispatch.ts
// 運行管理（dispatch）を組み立てる（DI）。出口の実装をポートに差し、ユースケースと入口を作る。業務のルールは書かない（docs/architecture.md の 11・12章）
import { prisma } from '../shared/config/database';
import { mqttClient } from '../shared/config/mqtt';
import { socketService } from '../shared/socketService';
import { DEFAULT_MAP_ID, MAP_SETTING_KEY } from '../shared/mqttService';
import { PrismaUnitOfWork } from '../shared/outbound/prismaUnitOfWork';
import { systemClock } from '../shared/outbound/systemClock';
import { consoleLogger } from '../shared/outbound/consoleLogger';
import { loadOpsSettings } from '../settings/settingsController';
import { onDispatchRequest } from '../dispatch/dispatchTrigger';
import type { DispatchEvent, DispatchEventPublisher } from '../dispatch/application/events';
import { makeAssignTask } from '../dispatch/application/assignTask';
import { makeCancelTask } from '../dispatch/application/cancelTask';
import { makeRunAutoDispatch } from '../dispatch/application/runAutoDispatch';
import { dispatchRepositories, PrismaDispatchReader } from '../dispatch/outbound/prismaDispatchRepositories';
import { PrismaDispatchSettings } from '../dispatch/outbound/prismaDispatchSettings';
import { MqttVehicleCommands } from '../dispatch/outbound/mqttVehicleCommands';
import { SocketVehicleLog } from '../dispatch/outbound/socketVehicleLog';
import { SocketDispatchNotifier } from '../dispatch/outbound/socketDispatchNotifier';
import { vehicleConditions, waypoints } from '../dispatch/outbound/otherContexts';
import { AutoDispatchScheduler } from '../dispatch/inbound/autoDispatchScheduler';
import { makeCancelTaskHandler } from '../dispatch/inbound/cancelTaskHandler';
import { makeAutoDispatchHandlers } from '../dispatch/inbound/autoDispatchHandlers';
import { presentAutoDispatchNote } from '../dispatch/inbound/presenters';

const AUTO_DISPATCH_INTERVAL_MS = Number(process.env.AUTO_DISPATCH_INTERVAL_MS) || 3000;

function createDispatch() {
  // ---- 出口 ----
  const uow = new PrismaUnitOfWork(prisma, dispatchRepositories);
  const reader = new PrismaDispatchReader(prisma);
  const settings = new PrismaDispatchSettings(prisma, { loadBatteryThresholds: loadOpsSettings, mapSettingKey: MAP_SETTING_KEY, defaultMapId: DEFAULT_MAP_ID });
  const commands = new MqttVehicleCommands(mqttClient);
  const vehicleLog = new SocketVehicleLog((id, level, message) => socketService.recordLog(id, level, message));
  const notifier = new SocketDispatchNotifier(socketService);
  const clock = systemClock;
  const logger = consoleLogger;

  // ---- イベントの購読者：画面に知らせる（＋下で、車両が空いたら自動割り当てをやり直す） ----
  const subscribers: ((e: DispatchEvent) => void)[] = [(e) => notifier.notify(e)];
  const events: DispatchEventPublisher = {
    publish(list: readonly DispatchEvent[]) {
      for (const e of list) for (const s of subscribers) s(e);
    },
  };

  // ---- ユースケース ----
  const assignTask = makeAssignTask({ uow, commands, vehicleLog, logger });
  const cancelTask = makeCancelTask({ uow, reader, commands, vehicleLog, clock });
  const runAutoDispatch = makeRunAutoDispatch({ reader, settings, conditions: vehicleConditions, waypoints, commands, vehicleLog, clock, logger, assignTask });

  // ---- 入口 ----
  const scheduler = new AutoDispatchScheduler({ run: runAutoDispatch, events, clock, intervalMs: AUTO_DISPATCH_INTERVAL_MS, onRequest: onDispatchRequest });
  // 車両が空いたら、見回りを待たずに自動割り当てをやり直す
  subscribers.push((e) => {
    if (e.type === 'VehicleFreed') scheduler.kick('タスクの中止で車両が空いた');
  });

  return {
    scheduler,
    events,
    assignTask,
    cancelTaskHandler: makeCancelTaskHandler({ cancelTask, events }),
    autoDispatchHandlers: makeAutoDispatchHandlers(scheduler),
    /** タスク一覧の autoDispatchNote */
    autoDispatchNote: (taskId: string) => presentAutoDispatchNote(scheduler.noteFor(taskId)),
  };
}

export const dispatch = createDispatch();
