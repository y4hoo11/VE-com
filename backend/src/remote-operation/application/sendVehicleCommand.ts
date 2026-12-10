// remote-operation/application/sendVehicleCommand.ts
// 画面からの単発の命令（一時停止・再開、積み降ろし完了、地点へ移動、ホームへ戻る、現在地の設定）を車両に送る。
// ルールは domain（packages/domain/src/remote-operation/vehicleCommand.ts）。送ったら記録に残す
import { decideVehicleCommand, readVehicleCommand, type CommandRefusal } from '@ve-con/domain';
import type { EmergencyRecovery, RemoteCommands, RemoteVehicleLog, RemoteVehicles } from './ports';

export type SendCommandResult = { ok: true } | { ok: false; refusal: CommandRefusal } | { ok: false; notDelivered: true };

export type SendVehicleCommand = (input: { role: string; actorName: string; data: unknown }) => Promise<SendCommandResult>;

export function makeSendVehicleCommand(deps: {
  vehicles: RemoteVehicles;
  emergency: EmergencyRecovery;
  isManualDriving: (vehicleId: string) => boolean;
  commands: RemoteCommands;
  vehicleLog: RemoteVehicleLog;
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
      activeTasks: () => deps.vehicles.countActiveTasks(vehicleId),
    });
    if (refusal) return { ok: false, refusal };

    deps.commands.send(vehicleId, command);
    await deps.vehicleLog.record(vehicleId, { kind: 'COMMAND_SENT', command, actorName });
    if (!deps.commands.isConnected()) return { ok: false, notDelivered: true };
    return { ok: true };
  };
}
