// safety/outbound/socketSafetyNotifier.ts
// 安全のドメインイベントを、画面への知らせ（Socket.IO）に直す。形は前の shared/socketService.ts・mqttService.ts と同じ。
// EmergencyStopSent（手動操縦を止める）は画面には送らない。main/server.ts が遠隔操作につなぐ
import type { VehicleUpdatePayload } from '../../shared/types';
import { notifyVehicleLog } from '../../shared/outbound/prismaVehicleLogWriter';
import { socketServer } from '../../shared/socketServer';
import type { SafetyEvent } from '../application/events';

export function notifySafetyEvent(event: SafetyEvent) {
  switch (event.type) {
    case 'EmergencyReported':
      socketServer.broadcast('vehicle:update', {
        id: event.vehicleId,
        status: 'ERROR',
        emergencyReason: event.reason,
        emergencyCode: event.code,
        emergencySource: event.source,
      } satisfies VehicleUpdatePayload);
      return;
    case 'EmergencyReleased':
      socketServer.broadcast('vehicle:update', { id: event.vehicleId, status: 'IDLE', emergencyReason: null } satisfies VehicleUpdatePayload);
      return;
    case 'VehicleLogWritten':
      notifyVehicleLog(event.log);
      return;
    case 'EmergencyStopSent':
      return;
  }
}
