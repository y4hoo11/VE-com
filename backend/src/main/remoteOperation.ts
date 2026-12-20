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
import { log } from '../remote-operation/log';
import { makeEventBus } from './eventBus';
import { pausedVehicles, pendingMoves, vehicleLogWriter } from './shared';
import { safety } from './safety';
import type { RemoteMap } from '../remote-operation/application/ports';

function createRemoteOperation() {
  // ---- 出口 ----
  const vehicles = new PrismaRemoteVehicles(prisma);
  const commands = new MqttRemoteCommands(mqttClient);
  const vehicleLog = new RemoteVehicleLogWriter(vehicleLogWriter);
  const emergency = { allowsRecovery: (id: string) => safety.latch.allowsRecovery(id), hasLatched: (id: string) => safety.latch.hasLatched(id) };
  const moves = { pendingMove: (id: string) => pendingMoves.get(id) };

  // ---- イベント：main/dispatch.ts が、操縦が終わったら自動割り当てをやり直す ----
  const events = makeEventBus<RemoteOperationEvent>();

  // ---- ユースケース ----
  const manualDrive = makeManualDrive({ sessions: new InMemoryDriveSessions(), vehicles, emergency, moves, commands, vehicleLog, events, clock: systemClock });

  // 車両の状態が変わったら、操縦中の車両が操縦を続けられるかを確かめる（REMOTE-064）。失敗しても、次の速さの指示で確かめ直す
  const vehicleChanged = (vehicleId: string) => {
    manualDrive.vehicleChanged(vehicleId).catch((err) =>
      log.error({ event: 'MANUAL_DRIVE_CHECK_FAILED', msg: '車両の状態が変わったときに、手動操縦を続けられるかの確かめ（または操縦の終了）が失敗した', vehicleId, err }),
    );
  };

  // Web から緊急停止を送ったら、その車両の手動操縦を打ち切る（安全のイベント。待たずにすぐ止める）
  // 車両から緊急停止が届いたら、解除の要る異常停止かを確かめて、そうなら打ち切る（REMOTE-064）
  safety.events.subscribe((e) => {
    if (e.type === 'EmergencyStopSent') manualDrive.stopForEmergency(e.vehicleId);
    if (e.type === 'EmergencyReported') vehicleChanged(e.vehicleId);
  });

  return {
    events,
    /** その車両が手動操縦中か（運行管理が使う） */
    isDriving: manualDrive.isDriving,
    /**
     * 車両が通信断になった（車両の状態監視のイベント。main/server.ts がつなぐ。
     * ここで main/fleetMonitoring.ts を import すると、fleetMonitoring → settings → auth → remoteOperation と輪になるため）
     */
    vehicleChanged,
    /** その利用者が手動操縦中か（認証が、別の端末からのログインを断るのに使う） */
    isUserDriving: manualDrive.isUserDriving,
    /**
     * 画面からの命令の受け口。使用する地図は main/server.ts が main/map.ts から渡す
     * （ここで main/map.ts を import すると、map → settings → auth → remoteOperation と輪になるため）
     */
    socketHandlers: (activeMap: RemoteMap) =>
      makeRemoteSocketHandlers({
        manualDrive,
        sendCommand: makeSendVehicleCommand({ vehicles, emergency, map: activeMap, isManualDriving: manualDrive.isDriving, isPaused: (id) => pausedVehicles.get(id) === true, commands, vehicleLog }),
      }),
    watcher: new ManualDriveWatcher(manualDrive),
  };
}

export const remoteOperation = createRemoteOperation();
