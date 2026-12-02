// safety/application/releaseEmergency.ts
// 緊急状態を解除する（FLEET-030・031・034・035）。管理者・オペレーターだけ。異常停止中の車両だけ。
//   1. やりかけの移動がある・あるか分からないときは、先に一時停止を送る（解除したとたんに続きを走り出さないように）
//   2. 車両に解除（CLEAR_EMERGENCY）を送る（送らないと、Web で解除しても実機は止まったまま）
//   3. ラッチする原因だけ忘れる（自己位置の喪失など、続いている原因は残す）
//   4. 今も異常停止中のときだけ待機中に戻す（読んだあとに車両が別の状態を知らせていたら、その事実を上書きしない。11.1）
//   5. 記録に残す（文の書き出しは、再起動したあとに「解除済みか」を記録から判断するのに使う。safety/wording.ts）
import { canReleaseEmergency, decideRelease, shouldHoldOnRelease, type ReleaseRefusal } from '@ve-con/domain';
import type { EmergencyLatch } from './emergencyLatch';
import type { SafetyEventPublisher } from './events';
import type { PendingMoves, SafetyCommands, SafetyVehicleLog, SafetyVehicles } from './ports';

export type ReleaseEmergencyResult =
  | { kind: 'refused'; reason: ReleaseRefusal | 'NO_VEHICLE_ID' }
  /** held … 移動を一時停止のままにした。connected … 命令を送った時点でブローカーにつながっていたか */
  | { kind: 'released'; held: boolean; connected: boolean };

export type ReleaseEmergency = (input: { vehicleId: string | undefined; role: string; actorName: string }) => Promise<ReleaseEmergencyResult>;

export function makeReleaseEmergency(deps: {
  latch: EmergencyLatch;
  vehicles: SafetyVehicles;
  commands: SafetyCommands;
  pendingMoves: PendingMoves;
  vehicleLog: SafetyVehicleLog;
  events: SafetyEventPublisher;
}): ReleaseEmergency {
  return async ({ vehicleId, role, actorName }) => {
    if (!canReleaseEmergency(role)) return { kind: 'refused', reason: 'VIEWER_CANNOT_RELEASE' };
    if (!vehicleId) return { kind: 'refused', reason: 'NO_VEHICLE_ID' };
    const refusal = decideRelease(await deps.vehicles.findStatus(vehicleId));
    if (refusal) return { kind: 'refused', reason: refusal };

    const held = shouldHoldOnRelease(deps.pendingMoves.pendingMove(vehicleId));
    if (held) deps.commands.pause(vehicleId);
    deps.commands.clearEmergency(vehicleId);
    deps.latch.release(vehicleId);

    if (await deps.vehicles.releaseIfInEmergency(vehicleId)) {
      deps.events.publish([{ type: 'EmergencyReleased', vehicleId }]);
    }
    const log = await deps.vehicleLog.write(vehicleId, { kind: 'RELEASED', held, actorName });
    deps.events.publish([{ type: 'VehicleLogWritten', log }]);
    return { kind: 'released', held, connected: deps.commands.isConnected() };
  };
}
