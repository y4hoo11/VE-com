// fleet-monitoring/application/receiveTelemetry.ts
// 車両から定期報告（MQTT の agv/{id}/telemetry）が届いた（FLEET-001〜008）。車両の状態の写しを更新する。2つに分ける：
//   arrived … 届いたその場で（列に入れる前に、届いた順に）呼ぶ。メモリだけを触る
//     1. PC1 の報告なら、やりかけの移動があるか・一時停止中かを覚える
//     2. 異常以外の状態が届いたら、安全が覚えている自動で戻る異常の原因を忘れる（解除の操作が要る原因は残す。FLEET-003・009）
//        （列で待たせると、あとから届いた緊急停止で立てたラッチを、前に届いた報告が消してしまうため。docs/architecture.md の 11.1）
//        異常停止中が届いたら、緊急停止の命令が届いたので、安全に送り直しをやめさせる（FLEET-037。列で待たせず、すぐ止める）
//     3. 状態の入った報告（自律走行PC から）なら、届いた時刻を覚える（FLEET-083）
//        （列では、まだ始まっていない報告が、あとから届いた状態の入っていない報告に置き換わって捨てられる。届いた時刻まで捨てないため）
//   write   … 車両ごとの列の中で呼ぶ（まだ始まっていない古い報告は捨てられ、最新の1件だけが走る）
//     4. 今の状態を読み、domain で決めて写す（無ければ登録する）。前の shared/mqttService.ts と同じく、トランザクションにしない
//        入っていない項目は前の値のまま（FLEET-110）。電池は 0〜100 に丸める（FLEET-081）
//        最後に届いた時刻は、3 で覚えた時刻があるときだけ書き換える。車体の安全装置からの状態の入っていない報告は、値を写すだけ（FLEET-083・005）
//        解除の操作が要る異常を覚えている異常停止中の車両が異常以外を知らせたら、異常停止中のままにし、続けて届く間は1回だけ記録に残す（FLEET-009）
//     5. 画面に写しを知らせる → 通信断から戻したら記録に残す → 状態が変わったら知らせる（自動割り当てのやり直し）
import { VehicleStatus, pendingMoveFromTelemetry, statusForNewVehicle, telemetryClearsEmergency, telemetryStatusUpdate } from '@ve-con/domain';
import type { FleetEventPublisher } from './events';
import type { Clock, EmergencyCauses, FleetVehicleLog, PausedStore, PendingMoveStore, TelemetryWriter } from './ports';

/** 届いた定期報告（入口が JSON を読んだもの。telemetry は画面にそのまま流す追加の項目を、入口が形を確かめて選んだもの） */
export interface TelemetryReport {
  vehicleId: string;
  message: Record<string, unknown>;
  telemetry: Record<string, unknown> | undefined;
}

export interface ReceiveTelemetry {
  /** 届いたその場で呼ぶ（メモリだけ。待たない） */
  arrived(vehicleId: string, message: Record<string, unknown>): void;
  /** 列の中で呼ぶ（DB に写して知らせる） */
  write(report: TelemetryReport): Promise<void>;
}

const num = (v: unknown) => (typeof v === 'number' ? v : undefined);
/** 状態の入った報告か（自律走行PC から届いた。知らない状態の値でも、自律走行PC は動いているので入っているとみなす。FLEET-083） */
const hasStatus = (m: Record<string, unknown>) => m.status !== undefined && m.status !== null;
/** 電池の値を 0〜100 に丸める（範囲の外の 150・-5 などが届いても、そのまま保存しない。FLEET-081） */
const battery = (v: unknown) => {
  const n = num(v);
  return n === undefined ? undefined : Math.min(100, Math.max(0, n));
};

export function makeReceiveTelemetry(deps: {
  vehicles: TelemetryWriter;
  pendingMoves: PendingMoveStore;
  paused: PausedStore;
  emergency: EmergencyCauses;
  vehicleLog: FleetVehicleLog;
  events: FleetEventPublisher;
  clock: Clock;
}): ReceiveTelemetry {
  // 異常停止中のままにしたと記録した車両（続けて届く待機中の報告のたびに記録しないため。メモリだけなので、再起動したら1回また残す）
  const keptLogged = new Set<string>();
  // 状態の入った報告が届いた時刻で、まだ DB に書いていないもの（車両ごと）
  const statusHeardAt = new Map<string, Date>();
  return {
    arrived(vehicleId, m) {
      const pending = pendingMoveFromTelemetry(m);
      if (pending !== undefined) deps.pendingMoves.set(vehicleId, pending);
      if (typeof m.paused === 'boolean') deps.paused.set(vehicleId, m.paused);
      if (telemetryClearsEmergency(m.status)) deps.emergency.forgetRecovered(vehicleId);
      else if (m.status === VehicleStatus.ERROR) deps.emergency.stoppedReported(vehicleId);
      if (hasStatus(m)) statusHeardAt.set(vehicleId, deps.clock.now());
    },

    async write({ vehicleId, message: m, telemetry }) {
      const now = deps.clock.now();
      // 最後に届いた時刻（状態の入った報告が届いていなければ undefined にし、変えない）
      const heardAt = statusHeardAt.get(vehicleId) ?? (hasStatus(m) ? now : undefined);
      statusHeardAt.delete(vehicleId);
      const prev = await deps.vehicles.findStatus(vehicleId);
      const update = telemetryStatusUpdate(prev, m.status, deps.emergency.hasLatched(vehicleId));
      const vehicle = await deps.vehicles.upsertFromTelemetry(
        vehicleId,
        {
          batteryLevel: battery(m.battery),
          status: update.next,
          currentX: num(m.x),
          currentY: num(m.y),
          currentTheta: num(m.theta),
          currentMapId: m.mapId || undefined,
          lastHeartbeat: heardAt,
        },
        {
          name: m.name || vehicleId,
          batteryLevel: battery(m.battery) ?? 100,
          status: statusForNewVehicle(m.status),
          currentX: m.x || 0,
          currentY: m.y || 0,
          currentTheta: m.theta || 0,
          currentMapId: m.mapId || null,
          lastHeartbeat: now,
        },
      );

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
      if (!update.keptInEmergency) keptLogged.delete(vehicleId);
      else if (!keptLogged.has(vehicleId)) {
        keptLogged.add(vehicleId);
        const log = await deps.vehicleLog.write(vehicleId, { kind: 'KEPT_IN_EMERGENCY', vehicleName: vehicle.name });
        deps.events.publish([{ type: 'VehicleLogWritten', log }]);
      }
      if (update.backOnline) {
        const log = await deps.vehicleLog.write(vehicleId, { kind: 'BACK_ONLINE' });
        deps.events.publish([{ type: 'VehicleLogWritten', log }]);
      }
      // 待機・充電中になった（空いた）車両があれば、割り当て待ちのタスクを渡す（運行管理が購読する）
      if (prev !== vehicle.status) deps.events.publish([{ type: 'VehicleStatusReported', vehicleId }]);
    },
  };
}
