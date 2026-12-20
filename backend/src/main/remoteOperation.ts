// main/remoteOperation.ts
// 遠隔操作（remote-operation）を組み立てる（DI）。出口の実装をポートに差し、ユースケースと入口を作る。業務のルールは書かない
import { prisma } from '../shared/config/database';
import { mqttClient } from '../shared/config/mqtt';
import { systemClock } from '../shared/outbound/systemClock';
import type { RemoteOperationEvent } from '../remote-operation/application/events';
import { makeManualDrive } from '../remote-operation/application/manualDrive';
import { makeSendVehicleCommand } from '../remote-operation/application/sendVehicleCommand';
import { MqttRemoteCommands } from '../remote-operation/outbound/mqttRemoteCommands';
import { PrismaRemoteVehicles } from '../remote-operation/outbound/prismaRemoteVehicles';
import { InMemoryDriveSessions } from '../remote-operation/outbound/inMemoryDriveSessions';
import { RemoteVehicleLogWriter } from '../remote-operation/outbound/remoteVehicleLog';
import { makeRemoteSocketHandlers } from '../remote-operation/inbound/socketHandlers';
import { ManualDriveWatcher } from '../remote-operation/inbound/manualDriveWatcher';
import { makeEventBus } from './eventBus';
import { pausedVehicles, vehicleLogWriter } from './shared';
import { safety } from './safety';
import type { RemoteMap } from '../remote-operation/application/ports';
import { pauseWatch, pauseWatcher } from './remoteOperationPause';

function createRemoteOperation() {
  // ---- 出口 ----
  const vehicles = new PrismaRemoteVehicles(prisma);
  const commands = new MqttRemoteCommands(mqttClient);
  const vehicleLog = new RemoteVehicleLogWriter(vehicleLogWriter);
  const emergency = { allowsRecovery: (id: string) => safety.latch.allowsRecovery(id), hasLatched: (id: string) => safety.latch.hasLatched(id) };

  // ---- イベント：main/dispatch.ts が、操縦が終わったら自動割り当てをやり直す ----
  const events = makeEventBus<RemoteOperationEvent>();

  // ---- ユースケース ----
  const manualDrive = makeManualDrive({ sessions: new InMemoryDriveSessions(), vehicles, emergency, commands, vehicleLog, events, clock: systemClock });

  // Web から緊急停止を送ったら、その車両の手動操縦を打ち切る（安全のイベント。待たずにすぐ止める）
  safety.events.subscribe((e) => {
    if (e.type === 'EmergencyStopSent') manualDrive.stopForEmergency(e.vehicleId);
  });

  return {
    events,
    /** その車両が手動操縦中か（運行管理が使う） */
    isDriving: manualDrive.isDriving,
    /** その利用者が手動操縦中か（認証が、別の端末からのログインを断るのに使う） */
    isUserDriving: manualDrive.isUserDriving,
    /**
     * 画面からの命令の受け口。使用する地図は main/server.ts が main/map.ts から渡す
     * （ここで main/map.ts を import すると、map → settings → auth → remoteOperation と輪になるため）
     */
    socketHandlers: (activeMap: RemoteMap) =>
      makeRemoteSocketHandlers({
        manualDrive,
        sendCommand: makeSendVehicleCommand({ vehicles, emergency, map: activeMap, isManualDriving: manualDrive.isDriving, isPaused: (id) => pausedVehicles.get(id) === true, commands, vehicleLog, events }),
      }),
    watcher: new ManualDriveWatcher(manualDrive),
    /** 一時停止が続いていないかの見回り（REMOTE-072。main/server.ts が始め、止める） */
    pauseWatcher,
    /** 一時停止の見回りの中身（シナリオのテストが「見回りが走る」に使う） */
    pauseWatch,
  };
}

export const remoteOperation = createRemoteOperation();

// 一時停止・再開を送ったら、一時停止の見回りが覚える（REMOTE-072・073）
remoteOperation.events.subscribe((e) => {
  if (e.type === 'PauseSent') pauseWatch.paused(e.vehicleId);
  else if (e.type === 'ResumeSent') pauseWatch.resumed(e.vehicleId);
});
