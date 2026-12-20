// safety/outbound/socketSafetyNotifier.ts
// 安全のドメインイベントを、画面への知らせ（Socket.IO）に直す。形は前の shared/socketService.ts・mqttService.ts と同じ。
// EmergencyStopSent（手動操縦を止める）は画面には送らない。main/server.ts が遠隔操作につなぐ。
// 緊急停止が届いていないこと（FLEET-036・037）は、全員の画面の上部の赤い帯（estop:undelivered）と、
// ログインしている管理者のベル（notice:new。各自の通知の設定で切っていても出す）に出し、届いたら両方消す
import type { EstopUndeliveredPayload, VehicleUpdatePayload } from '../../shared/types';
import { notifyVehicleLog } from '../../shared/outbound/prismaVehicleLogWriter';
import { clearNotice, sendNotice } from '../../shared/outbound/socketNotices';
import { socketServer } from '../../shared/socketServer';
import type { SafetyEvent } from '../application/events';
import { estopUndeliveredText } from '../wording';

/** 画面の赤い帯に出す一覧（estop:undelivered） */
export const undeliveredPayload = (vehicleIds: readonly string[]): EstopUndeliveredPayload => ({
  vehicles: vehicleIds.map((vehicleId) => ({ vehicleId, text: estopUndeliveredText(vehicleId) })),
});

const undeliveredKey = (vehicleId: string) => `ESTOP_UNDELIVERED:${vehicleId}`;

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
    case 'EstopUndelivered':
      socketServer.broadcast('estop:undelivered', undeliveredPayload(event.undelivered));
      sendNotice(['ADMIN'], { key: undeliveredKey(event.vehicleId), level: 'ERROR', text: estopUndeliveredText(event.vehicleId), vehicleId: event.vehicleId, always: true });
      return;
    case 'EstopDelivered':
      socketServer.broadcast('estop:undelivered', undeliveredPayload(event.undelivered));
      clearNotice(['ADMIN'], undeliveredKey(event.vehicleId));
      return;
    case 'EmergencyStopSent':
      return;
  }
}
