// remote-operation/application/sendVehicleCommand.ts
// 画面からの単発の命令（一時停止・再開、積み降ろし完了、地点へ移動、ホームへ戻る、現在地の設定）を車両に送る。
// ルールは domain（packages/domain/src/remote-operation/vehicleCommand.ts）。記録に残してから送る。
// 一時停止・再開を送ったら、イベントで知らせる（一時停止が 10 分続いたら警告する。REMOTE-072・073）
import { decideVehicleCommand, readVehicleCommand, type CommandRefusal } from '@ve-con/domain';
import type { RemoteOperationEventPublisher } from './events';
import type { EmergencyRecovery, RemoteCommands, RemoteMap, RemoteVehicleLog, RemoteVehicles } from './ports';

export type SendCommandResult =
  | { ok: true }
  | { ok: false; refusal: CommandRefusal }
  | { ok: false; unknownWaypoint: { target: string; mapId: string } }
  | { ok: false; notDelivered: true };

export type SendVehicleCommand = (input: { role: string; actorName: string; data: unknown }) => Promise<SendCommandResult>;

export function makeSendVehicleCommand(deps: {
  vehicles: RemoteVehicles;
  emergency: EmergencyRecovery;
  map: RemoteMap;
  isManualDriving: (vehicleId: string) => boolean;
  /** 車両が一時停止中だと知らせてきているか（車両の状態監視が定期報告から覚えたもの） */
  isPaused: (vehicleId: string) => boolean;
  commands: RemoteCommands;
  vehicleLog: RemoteVehicleLog;
  events: RemoteOperationEventPublisher;
}): SendVehicleCommand {
  return async ({ role, actorName, data }) => {
    const read = readVehicleCommand(role, data);
    if ('refusal' in read) return { ok: false, refusal: read.refusal };
    const { vehicleId, command } = read;

    const refusal = await decideVehicleCommand(command, {
      status: await deps.vehicles.findStatus(vehicleId),
      recoverable: () => deps.emergency.allowsRecovery(vehicleId),
      latched: () => deps.emergency.hasLatched(vehicleId),
      isManualDriving: () => deps.isManualDriving(vehicleId),
      paused: () => deps.isPaused(vehicleId),
      activeTasks: () => deps.vehicles.countActiveTasks(vehicleId),
    });
    if (refusal) return { ok: false, refusal };

    // 使用する地図に無い地点へは送らない（タスクを作るときの DISPATCH-135 と同じ。REMOTE-079）
    if (command.type === 'GOTO' && 'target' in command) {
      const mapId = await deps.map.activeMapId();
      if (!deps.map.hasWaypoint(mapId, command.target)) return { ok: false, unknownWaypoint: { target: command.target, mapId } };
    }

    // 先に車両の記録に残してから送る。記録できなければ（例外）送らないので、もう一度送っても同じ命令が2回届かない（REMOTE-053）。
    // 車両との通信網につながっていなくても、記録して送り、届いていないと返す（REMOTE-007）
    await deps.vehicleLog.record(vehicleId, { kind: 'COMMAND_SENT', command, actorName });
    deps.commands.send(vehicleId, command);
    if (command.type === 'PAUSE') deps.events.publish([{ type: 'PauseSent', vehicleId }]);
    else if (command.type === 'RESUME') deps.events.publish([{ type: 'ResumeSent', vehicleId }]);
    if (!deps.commands.isConnected()) return { ok: false, notDelivered: true };
    return { ok: true };
  };
}
