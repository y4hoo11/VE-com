// fleet-monitoring/application/reportMapSwitch.ts
// 車両から地図の切り替えの結果（MQTT の agv/{id}/map。docs/agv_protocol.md 2-8）が届いた。重さを付けて車両の記録に残す（画面のお知らせにも出る。MAP-013）。
// 失敗（FAILED）なら、直せる管理者に知らせる（MAP-089。イベントで、ログインしている管理者のベルに出す）。
// 知らない state（MAP-037）と、まだ DB に無い車両の分（MAP-014）は車両の記録に残さず、開発者向けの記録に警告を残す
import { mapSwitchLogLevel } from '@ve-con/domain';
import type { FleetEventPublisher } from './events';
import type { FleetVehicleLog, FleetVehicles, Logger } from './ports';

/** 車両が知らせてくる、地図の切り替えの失敗の state（docs/agv_protocol.md 2-8） */
const MAP_SWITCH_FAILED = 'FAILED';

export type ReportMapSwitch = (input: { vehicleId: string; message: Record<string, unknown> }) => Promise<void>;

export function makeReportMapSwitch(deps: { vehicles: FleetVehicles; vehicleLog: FleetVehicleLog; events: FleetEventPublisher; logger: Logger }): ReportMapSwitch {
  return async ({ vehicleId, message }) => {
    const state = typeof message.state === 'string' ? message.state : '';
    const mapId = typeof message.mapId === 'string' ? message.mapId : null;
    const level = mapSwitchLogLevel(state);
    if (!level) {
      // 知らない値の扱いは、タスクの進捗（DISPATCH-078 の TASK_PROGRESS_UNKNOWN）にそろえる
      deps.logger.warn({
        event: 'MAP_SWITCH_UNKNOWN',
        msg: `${vehicleId} から知らない種類の地図の切り替えの知らせが届いたので、車両の記録には残さなかった`,
        vehicleId,
        detail: { mapId, state: typeof message.state === 'string' ? message.state : null },
      });
      return;
    }
    if (!(await deps.vehicles.exists(vehicleId))) {
      // 未登録の車両の扱いは、緊急停止の知らせ（EMERGENCY_FROM_UNKNOWN_VEHICLE）にそろえる。登録もしない
      deps.logger.warn({
        event: 'MAP_SWITCH_FROM_UNKNOWN_VEHICLE',
        msg: `登録されていない車両 ${vehicleId} からの地図の切り替えの知らせなので、車両の記録には残さなかった`,
        vehicleId,
        detail: { mapId, state },
      });
      return;
    }
    const reason = typeof message.reason === 'string' && message.reason ? message.reason : null;
    // details に state などを残す（画面はこれで、お知らせを出すかを決める）
    const details = { kind: 'MAP', ...message };
    const log = await deps.vehicleLog.write(vehicleId, { kind: 'MAP_SWITCH', level, state, mapId: message.mapId, reason, details });
    deps.events.publish([{ type: 'VehicleLogWritten', log }]);
    if (state === MAP_SWITCH_FAILED) deps.events.publish([{ type: 'MapSwitchFailed', vehicleId, mapId }]);
  };
}
