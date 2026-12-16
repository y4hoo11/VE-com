// main/dispatch.ts
// 運行管理（dispatch）を組み立てる（DI）。出口の実装をポートに差し、ユースケースと入口を作る。業務のルールは書かない（docs/architecture.md の 11・12章）
import { prisma } from '../shared/config/database';
import { OPEN_TASK_STATUSES } from '@ve-con/domain';
import { mqttClient } from '../shared/config/mqtt';
import { socketServer } from '../shared/socketServer';
import { recordVehicleLog } from '../shared/outbound/prismaVehicleLogWriter';
import { PrismaUnitOfWork } from '../shared/outbound/prismaUnitOfWork';
import { systemClock } from '../shared/outbound/systemClock';
import { log as dispatchLog } from '../dispatch/log';
import type { DispatchEvent, DispatchEventPublisher } from '../dispatch/application/events';
import { makeAssignTask } from '../dispatch/application/assignTask';
import { makeCancelTask } from '../dispatch/application/cancelTask';
import { makeRunAutoDispatch } from '../dispatch/application/runAutoDispatch';
import { makeAssignTaskManually } from '../dispatch/application/assignTaskManually';
import { makeCreateTask } from '../dispatch/application/createTask';
import { makeReissueTask } from '../dispatch/application/reissueTask';
import { makeTaskProgress } from '../dispatch/application/taskProgress';
import { makeTaskQueries } from '../dispatch/application/taskQueries';
import { makeUpdateTask } from '../dispatch/application/updateTask';
import { dispatchRepositories, PrismaDispatchReader } from '../dispatch/outbound/prismaDispatchRepositories';
import { MqttVehicleCommands } from '../dispatch/outbound/mqttVehicleCommands';
import { SocketVehicleLog } from '../dispatch/outbound/socketVehicleLog';
import { SocketDispatchNotifier } from '../dispatch/outbound/socketDispatchNotifier';
import { makeDispatchSettings, makeVehicleConditions, makeWaypoints } from '../dispatch/outbound/otherContexts';
import { AutoDispatchScheduler } from '../dispatch/inbound/autoDispatchScheduler';
import { makeCancelTaskHandler } from '../dispatch/inbound/cancelTaskHandler';
import { makeAutoDispatchHandlers } from '../dispatch/inbound/autoDispatchHandlers';
import { presentAutoDispatchNote } from '../dispatch/inbound/presenters';
import { makeTaskHandlers } from '../dispatch/inbound/taskHandlers';
import { makeTaskProgressReceiver } from '../dispatch/inbound/taskProgressReceiver';
import { makeAssignAck } from '../dispatch/application/assignAck';
import { makeCancelAck } from '../dispatch/application/cancelAck';
import { AckWatcher } from '../dispatch/inbound/ackWatcher';

/** 運行管理システムが自分で緊急停止をかけたときの、操作した人の名前（車両の記録に残る） */
const SYSTEM_ACTOR = '運行管理システム';
import type { LogLevel } from '@prisma/client';
import { vehicleLogWriter } from './shared';
import { safety } from './safety';
import { fleetMonitoring } from './fleetMonitoring';
import { remoteOperation } from './remoteOperation';
import { settings as settingsContext } from './settings';
import { map } from './map';

const AUTO_DISPATCH_INTERVAL_MS = Number(process.env.AUTO_DISPATCH_INTERVAL_MS) || 3000;

function createDispatch() {
  // ---- 出口 ----
  const uow = new PrismaUnitOfWork(prisma, dispatchRepositories);
  const reader = new PrismaDispatchReader(prisma);
  // 地図に、未完了のタスクの出発地・目的地を読む口を差す（使っている地点は直させない。MAP-047）
  map.useOpenTasks({ list: () => reader.listTasks({ statuses: OPEN_TASK_STATUSES, order: 'newest' }) });
  const settings = makeDispatchSettings({
    autoDispatchEnabled: () => settingsContext.queries.autoDispatchEnabled(),
    ops: () => settingsContext.queries.ops(),
    activeMapId: () => settingsContext.queries.activeMapId(),
    operatingHours: () => settingsContext.queries.operatingHours(),
  });
  const waypoints = makeWaypoints((mapId, name) => map.waypoints.find(mapId, name));
  const commands = new MqttVehicleCommands(mqttClient);
  const vehicleLog = new SocketVehicleLog((vehicleId, level: LogLevel, message, details) =>
    recordVehicleLog(vehicleLogWriter, { vehicleId, level, message, ...(details ? { details } : {}) }),
  );
  const notifier = new SocketDispatchNotifier({
    broadcastTasksChanged: () => socketServer.broadcast('tasks:changed'),
    broadcastVehicleUpdate: (update) => socketServer.broadcast('vehicle:update', update),
    broadcastTaskProgress: (payload) => socketServer.broadcast('task:progress', payload),
  });
  const vehicleConditions = makeVehicleConditions({
    isManualDriving: remoteOperation.isDriving,
    hasLatchedEmergency: (id) => safety.latch.hasLatched(id),
    pendingMove: fleetMonitoring.pendingMove,
  });
  const clock = systemClock;
  const logger = dispatchLog;

  // ---- イベントの購読者：画面に知らせる（＋下で、車両が空いたら自動割り当てをやり直す） ----
  const subscribers: ((e: DispatchEvent) => void)[] = [(e) => notifier.notify(e)];
  const events: DispatchEventPublisher = {
    publish(list: readonly DispatchEvent[]) {
      for (const e of list) for (const s of subscribers) s(e);
    },
  };

  // ---- ユースケース ----
  const assignTask = makeAssignTask({ uow, commands, vehicleLog, logger });
  const runAutoDispatch = makeRunAutoDispatch({ reader, settings, conditions: vehicleConditions, waypoints, commands, vehicleLog, clock, logger, assignTask });
  const assignTaskManually = makeAssignTaskManually({ reader, settings, conditions: vehicleConditions, assignTask, clock });
  const createTask = makeCreateTask({ uow, reader, settings, waypoints });
  const reissueTask = makeReissueTask({ uow, reader });
  const systemStop = {
    async emergencyStop(vehicleId: string) {
      await safety.emergencyStop({ vehicleId, actorName: SYSTEM_ACTOR });
    },
  };
  const cancelAck = makeCancelAck({ uow, vehicleLog, safety: systemStop, clock, logger });
  const cancelTask = makeCancelTask({ uow, reader, commands, vehicleLog, clock, logger, cancelAck });
  const updateTask = makeUpdateTask({ uow, reader, clock, commands, cancelAck });
  const assignAck = makeAssignAck({
    uow,
    reader,
    commands,
    vehicleLog,
    safety: systemStop,
    clock,
    logger,
  });
  const taskProgress = makeTaskProgress({ uow, reader, vehicleLog, clock, logger, assignAck, cancelAck });

  // ---- 入口 ----
  // ほかのコンテキストのイベントで、見回りを待たずに自動割り当てをやり直す（見回りを始めるときに購読する）：
  // 定期報告で車両の状態が変わった（車両の状態監視）・手動操縦が終わった（遠隔操作）・設定が変わった（設定と承認）
  const onOtherContexts = (kick: (reason: string) => void) => {
    fleetMonitoring.events.subscribe((e) => {
      if (e.type === 'VehicleStatusReported') kick('車両の状態の変化');
    });
    remoteOperation.events.subscribe((e) => {
      if (e.type === 'ManualDriveEnded') kick('手動操縦の終了');
    });
    settingsContext.events.subscribe((e) => {
      if (e.type === 'SettingsChanged') kick('設定の変更');
    });
  };
  const scheduler = new AutoDispatchScheduler({ run: runAutoDispatch, events, clock, intervalMs: AUTO_DISPATCH_INTERVAL_MS, onRequest: onOtherContexts });
  // 運行管理の中のイベント：車両が空いた・タスクを作った・変えたら、見回りを待たずに自動割り当てをやり直す
  const KICK: Partial<Record<DispatchEvent['type'], string>> = {
    VehicleFreed: 'タスクの中止で車両が空いた',
    TaskCreated: 'タスクの作成',
    TaskReissued: 'タスクの再発行',
    TaskUpdated: 'タスクの更新',
    TaskFinishedByVehicle: 'タスクの終了',
    TaskReturnedToPending: '受け取りが確かめられず割り当て待ちに戻した',
  };
  subscribers.push((e) => {
    const reason = KICK[e.type];
    if (reason) scheduler.kick(reason);
  });

  return {
    scheduler,
    /** 割り当て・中止の受け取りの見回り（main/server.ts が始める・止める） */
    ackWatcher: new AckWatcher({ checks: [() => assignAck.checkTimeouts(), () => cancelAck.checkTimeouts()], events, logger }),
    cancelTaskHandler: makeCancelTaskHandler({ cancelTask, events }),
    autoDispatchHandlers: makeAutoDispatchHandlers(scheduler),
    taskHandlers: makeTaskHandlers({
      queries: makeTaskQueries(reader),
      createTask,
      assignTaskManually,
      updateTask,
      reissueTask,
      events,
      autoDispatchNote: (taskId: string) => presentAutoDispatchNote(scheduler.noteFor(taskId)),
    }),
    /** 車両からの進捗（MQTT の agv/{id}/task）の受け取り口。main/server.ts が MQTT の受信につなぐ */
    taskProgressReceiver: makeTaskProgressReceiver({ progress: taskProgress, events }),
  };
}

export const dispatch = createDispatch();
