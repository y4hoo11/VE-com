// fleet-monitoring/application/receiveTelemetry.ts
// 車両から定期報告（MQTT の agv/{id}/telemetry）が届いた（FLEET-001〜008）。車両の状態の写しを更新する。
//   1. PC1 の報告なら、やりかけの移動があるかを覚える
//   2. 異常以外の状態が届いたら、安全が覚えている異常の原因を忘れる（前と同じく、写しを書く前に）
//   3. 車両の行をロックして今の状態を読み、domain で決めて写す（無ければ登録する。11.1）
//   4. 画面に写しを知らせる → 通信断から戻したら記録に残す → 状態が変わったら知らせる（自動割り当てのやり直し）
import { pendingMoveFromTelemetry, statusForNewVehicle, telemetryClearsEmergency, telemetryStatusUpdate } from '@ve-con/domain';
import type { FleetEventPublisher } from './events';
import type { Clock, EmergencyCauses, FleetUnitOfWork, FleetVehicleLog, PendingMoveStore } from './ports';

/** 届いた定期報告（入口が JSON を読んだもの。telemetry は画面にそのまま流す追加の項目を、入口が形を確かめて選んだもの） */
export interface TelemetryReport {
  vehicleId: string;
  message: Record<string, unknown>;
  telemetry: Record<string, unknown> | undefined;
}

export type ReceiveTelemetry = (report: TelemetryReport) => Promise<void>;

const num = (v: unknown) => (typeof v === 'number' ? v : undefined);

export function makeReceiveTelemetry(deps: {
  uow: FleetUnitOfWork;
  pendingMoves: PendingMoveStore;
  emergency: EmergencyCauses;
  vehicleLog: FleetVehicleLog;
  events: FleetEventPublisher;
  clock: Clock;
}): ReceiveTelemetry {
  return async ({ vehicleId, message: m, telemetry }) => {
    const pending = pendingMoveFromTelemetry(m);
    if (pending !== undefined) deps.pendingMoves.set(vehicleId, pending);
    if (telemetryClearsEmergency(m.status)) deps.emergency.forgetAll(vehicleId);

    const now = deps.clock.now();
    const { prev, vehicle, backOnline } = await deps.uow.run(async ({ vehicles }) => {
      await vehicles.lock(vehicleId);
      const prev = await vehicles.findStatus(vehicleId);
      const update = telemetryStatusUpdate(prev, m.status);
      const vehicle = await vehicles.upsertFromTelemetry(
        vehicleId,
        {
          batteryLevel: num(m.battery),
          status: update.next,
          currentX: num(m.x),
          currentY: num(m.y),
          currentTheta: num(m.theta),
          currentMapId: m.mapId || undefined,
          lastHeartbeat: now,
        },
        {
          name: m.name || vehicleId,
          batteryLevel: num(m.battery) ?? 100,
          status: statusForNewVehicle(m.status),
          currentX: m.x || 0,
          currentY: m.y || 0,
          currentTheta: m.theta || 0,
          currentMapId: m.mapId || null,
          lastHeartbeat: now,
        },
      );
      return { prev, vehicle, backOnline: update.backOnline };
    });

    deps.events.publish([
      {
        type: 'VehicleCopyChanged',
        change: {
          id: vehicle.id,
          status: vehicle.status,
          batteryLevel: vehicle.batteryLevel,
          currentX: vehicle.currentX,
          currentY: vehicle.currentY,
          currentTheta: vehicle.currentTheta,
          currentMapId: vehicle.currentMapId, // 地図が切り替わったら、画面の地図も変える
          telemetry,
        },
      },
    ]);
    if (backOnline) {
      const log = await deps.vehicleLog.write(vehicleId, { kind: 'BACK_ONLINE' });
      deps.events.publish([{ type: 'VehicleLogWritten', log }]);
    }
    // 待機・充電中になった（空いた）車両があれば、割り当て待ちのタスクを渡す（運行管理が購読する）
    if (prev !== vehicle.status) deps.events.publish([{ type: 'VehicleStatusReported', vehicleId }]);
  };
}
