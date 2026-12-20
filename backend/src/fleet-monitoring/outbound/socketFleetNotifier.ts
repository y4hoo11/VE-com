// fleet-monitoring/outbound/socketFleetNotifier.ts
// 車両の状態監視のドメインイベントを、画面への知らせ（Socket.IO）に直す。名前と形は前の shared/socketService.ts と同じ。
// VehicleStatusReported（自動割り当てのやり直し）は画面には送らない。main/dispatch.ts が運行管理につなぐ
import type { VehicleClearancePayload, VehiclePathPayload, VehicleUpdatePayload } from '../../shared/types';
import { notifyVehicleLog } from '../../shared/outbound/prismaVehicleLogWriter';
import { oneTimeKey, sendNotice } from '../../shared/outbound/socketNotices';
import { mapSwitchFailedText } from '../wording';
import { socketServer } from '../../shared/socketServer';
import type { FleetEvent } from '../application/events';

export function notifyFleetEvent(event: FleetEvent) {
  switch (event.type) {
    case 'VehicleCopyChanged':
      socketServer.broadcast('vehicle:update', event.change as VehicleUpdatePayload);
      return;
    case 'VehiclesChanged':
      // 車両の登録・削除があった（画面は車両一覧を取り直す）
      socketServer.broadcast('vehicles:changed');
      return;
    case 'VehicleLogWritten':
      notifyVehicleLog(event.log);
      return;
    case 'VehiclePathReported':
      socketServer.broadcast('vehicle:path', { id: event.vehicleId, points: event.points, goal: event.goal } satisfies VehiclePathPayload);
      return;
    case 'VehicleClearanceReported': {
      const payload: VehicleClearancePayload = { id: event.vehicleId, scan8: event.scan8 };
      if (event.usFront !== undefined) payload.usFront = event.usFront;
      // 1秒に5回届く。回線が詰まっているときは捨ててよい（すぐ次が来る）
      socketServer.broadcastVolatile('vehicle:clearance', payload);
      return;
    }
    case 'MapSwitchFailed':
      // ログインしている管理者のベルに出す（MAP-089。残さない）。種類は、車両の記録の重さ（失敗は異常。MAP-013）にそろえる
      sendNotice(['ADMIN'], { key: oneTimeKey('MAP_SWITCH_FAILED', event.vehicleId), level: 'ERROR', text: mapSwitchFailedText(event.vehicleId, event.mapId), vehicleId: event.vehicleId, always: false });
      return;
    case 'VehicleStatusReported':
      return;
  }
}
