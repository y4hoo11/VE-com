// fleet-monitoring/application/reportMapSwitch.ts
// 車両から地図の切り替えの結果（MQTT の agv/{id}/map。docs/agv_protocol.md 2-8）が届いた。重さを付けて車両の記録に残す（画面のお知らせにも出る）。
// 知らない state と、まだ DB に無い車両の分は残さない
import { mapSwitchLogLevel } from '@ve-con/domain';
import type { FleetEventPublisher } from './events';
import type { FleetVehicleLog, FleetVehicles } from './ports';

export type ReportMapSwitch = (input: { vehicleId: string; message: Record<string, unknown> }) => Promise<void>;

export function makeReportMapSwitch(deps: { vehicles: FleetVehicles; vehicleLog: FleetVehicleLog; events: FleetEventPublisher }): ReportMapSwitch {
  return async ({ vehicleId, message }) => {
    const state = typeof message.state === 'string' ? message.state : '';
    const level = mapSwitchLogLevel(state);
    if (!level) return;
    if (!(await deps.vehicles.exists(vehicleId))) return;
    const reason = typeof message.reason === 'string' && message.reason ? message.reason : null;
    // details に state などを残す（画面はこれで、お知らせを出すかを決める）
    const details = { kind: 'MAP', ...message };
    const log = await deps.vehicleLog.write(vehicleId, { kind: 'MAP_SWITCH', level, state, mapId: message.mapId, reason, details });
    deps.events.publish([{ type: 'VehicleLogWritten', log }]);
  };
}
