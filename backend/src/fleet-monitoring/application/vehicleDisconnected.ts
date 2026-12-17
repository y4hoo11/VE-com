// fleet-monitoring/application/vehicleDisconnected.ts
// 車両（PC1）との接続が切れた（MQTT の agv/{id}/online が false。遺言）。5秒を待たずにすぐ通信断にする（FLEET-020）。
// すでに通信断の車両は変えない。異常停止中でも通信断にし、異常の原因と解除待ちの緊急停止は安全が覚えたまま（FLEET-125）
import { DISCONNECT_KEEPS_STATUSES } from '@ve-con/domain';
import type { FleetEventPublisher } from './events';
import type { FleetVehicleLog, FleetVehicles } from './ports';

export type VehicleDisconnected = (vehicleId: string) => Promise<void>;

export function makeVehicleDisconnected(deps: { vehicles: FleetVehicles; vehicleLog: FleetVehicleLog; events: FleetEventPublisher }): VehicleDisconnected {
  return async (vehicleId) => {
    if (!(await deps.vehicles.markOfflineUnless(vehicleId, DISCONNECT_KEEPS_STATUSES))) return;
    deps.events.publish([{ type: 'VehicleCopyChanged', change: { id: vehicleId, status: 'OFFLINE' } }]);
    const log = await deps.vehicleLog.write(vehicleId, { kind: 'PC1_DISCONNECTED' });
    deps.events.publish([{ type: 'VehicleLogWritten', log }]);
  };
}
