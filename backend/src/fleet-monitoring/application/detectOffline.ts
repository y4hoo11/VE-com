// fleet-monitoring/application/detectOffline.ts
// 定期報告が一定時間（5秒）届かない車両を通信断にする（FLEET-021・022）。見回り（fleet-monitoring/inbound/offlineWatcher.ts）が1秒ごとに呼ぶ。
// 異常停止中の車両と、【仮】テスト用に手でオンラインにした車両は見張らない
import { OFFLINE_AFTER_MS, heartbeatDeadline } from '@ve-con/domain';
import type { FleetEventPublisher } from './events';
import type { Clock, FleetVehicleLog, FleetVehicles, TestOnlineStore } from './ports';

export type DetectOffline = () => Promise<void>;

export function makeDetectOffline(deps: {
  vehicles: FleetVehicles;
  testOnline: TestOnlineStore;
  vehicleLog: FleetVehicleLog;
  events: FleetEventPublisher;
  clock: Clock;
}): DetectOffline {
  return async () => {
    const deadline = heartbeatDeadline(deps.clock.now());
    const excluded = deps.testOnline.list();
    for (const id of await deps.vehicles.findStale(deadline, excluded)) {
      // 確認している間に定期報告が届いた車両は変えない（同じ条件のときだけ書く）
      if (!(await deps.vehicles.markOfflineIfStale(id, deadline, excluded))) continue;
      deps.events.publish([{ type: 'VehicleCopyChanged', change: { id, status: 'OFFLINE' } }]);
      const log = await deps.vehicleLog.write(id, { kind: 'HEARTBEAT_LOST', afterMs: OFFLINE_AFTER_MS });
      deps.events.publish([{ type: 'VehicleLogWritten', log }]);
    }
  };
}
