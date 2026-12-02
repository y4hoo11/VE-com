// safety/application/requestEmergencyStop.ts
// 画面から緊急停止を押した（FLEET-032・033）。だれでも押せる（安全のため閲覧者も）。
// 命令を送る → すぐラッチ扱いにする（車両から異常が届くまで DB の状態は変えない）→ 手動操縦中なら止める（イベント。すぐに publish する）→ 記録に残す。
// 緊急停止の命令の QoS は今のまま（0。届いたかを確かめて送り直す FLEET-036・037 は @ready で、まだ入れていない。docs/architecture.md の 11.1）
import type { EmergencyLatch } from './emergencyLatch';
import type { SafetyEventPublisher } from './events';
import type { SafetyCommands, SafetyVehicleLog, SafetyVehicles } from './ports';

export type EmergencyStopResult =
  | { kind: 'refused'; reason: 'VEHICLE_NOT_FOUND' }
  /** connected … 命令を送った時点で、ブローカーにつながっていたか（つながっていなければ、再接続まで待たされる） */
  | { kind: 'sent'; connected: boolean };

export type RequestEmergencyStop = (input: { vehicleId: string; actorName: string }) => Promise<EmergencyStopResult>;

export function makeRequestEmergencyStop(deps: {
  latch: EmergencyLatch;
  vehicles: SafetyVehicles;
  commands: SafetyCommands;
  vehicleLog: SafetyVehicleLog;
  events: SafetyEventPublisher;
}): RequestEmergencyStop {
  return async ({ vehicleId, actorName }) => {
    if ((await deps.vehicles.findStatus(vehicleId)) === null) return { kind: 'refused', reason: 'VEHICLE_NOT_FOUND' };

    deps.commands.emergencyStop(vehicleId);
    deps.latch.recordWebEstop(vehicleId);
    // 手動操縦は、記録を書くのを待たずにすぐ止める（その間に速さの命令が送られないように）
    deps.events.publish([{ type: 'EmergencyStopSent', vehicleId }]);

    const log = await deps.vehicleLog.write(vehicleId, { kind: 'WEB_ESTOP', actorName });
    deps.events.publish([{ type: 'VehicleLogWritten', log }]);
    return { kind: 'sent', connected: deps.commands.isConnected() };
  };
}
