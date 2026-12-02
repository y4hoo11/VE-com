// dispatch/assignment.ts
// 割り当ての「決め方」（spec/dispatch/auto-assign.feature）。DB・MQTT・時計に触らない。今の時刻は ctx.now で受け取る
//   - vehicleBlocker … その車両に割り当てられない理由（手動の割り当てと自動割り当ての両方で使う）
//   - planAssignments … 割り当て待ちのタスクを、どの車両に渡すか決める（自動割り当て）
// 理由はコード（と、文に入れる値）で返す。画面の文言は返さない（docs/architecture.md の 11章。今は backend の dispatch/wording.ts が文にする）
import { VehicleStatus } from './vehicle.js';

export interface Point {
  x: number;
  y: number;
}

export interface PlanVehicle {
  id: string;
  status: VehicleStatus;
  batteryLevel: number;
  currentX: number;
  currentY: number;
  currentMapId: string | null;
  lastHeartbeat: Date | null;
}

export interface PlanTask {
  id: string;
  priority: number;
  startLocation: string | null;
  targetLocation: string | null;
  scheduledAt: Date | null;
  createdAt: Date;
}

export interface BlockerContext {
  battMin: number; // これ未満の電池残量の車両には割り当てない
  busyVehicleIds: ReadonlySet<string>; // ASSIGNED / IN_PROGRESS のタスクを持っている車両
  manualVehicleIds: ReadonlySet<string>; // 手動操縦中の車両
  // 解除が必要な緊急停止を覚えている車両（Web から止めた直後は、ROS から ERROR が返るまで DB の status は変わらない）
  emergencyVehicleIds: ReadonlySet<string>;
}

export interface PlanContext extends BlockerContext {
  now: Date;
  battWarn: number; // 充電中の車両は、これ以上たまっていれば使う
  activeMapId: string; // 全車両が使っている地図（設定「使用する地図の切り替え」）
  movingVehicleIds: ReadonlySet<string>; // 地点へ移動・ホームへ戻るなど、タスクでない移動の途中の車両
  heartbeatMaxAgeMs: number; // これより長く telemetry が届いていない車両は使わない（オフライン判定の 5 秒より前に避ける）
  resolve: (name: string | null) => Point | null; // 地点名 → 座標（今の地図で）
}

/** その車両に割り当てられない理由 */
export type VehicleBlocker =
  | { code: 'OFFLINE' } // 通信断
  | { code: 'ERROR' } // 異常停止中
  | { code: 'EMERGENCY_LATCHED' } // 緊急停止の解除待ち
  | { code: 'BUSY' } // ほかのタスクの担当中
  | { code: 'MANUAL_DRIVING' } // 手動操縦中
  | { code: 'BATTERY_BELOW_MIN'; battMin: number } // 電池残量が「割り当てない電池残量」未満
  // ここから下は自動割り当てだけ（人なら判断できる場合も避ける）
  | { code: 'HEARTBEAT_STALE' } // 通信が途切れている
  | { code: 'MOVING' } // 移動中
  | { code: 'CHARGING_BELOW_WARN'; battWarn: number } // 充電中で、バッテリー警告未満
  | { code: 'OTHER_MAP'; mapId: string }; // 別の地図にいる

/** 割り当てなかったタスクの理由（割り当ての決め方が決めるもの） */
export type PlanWaitingReason =
  | { code: 'SCHEDULED_LATER' } // 予定日時になったら割り当てる
  | { code: 'START_NOT_ON_MAP'; location: string | null; mapId: string } // 出発地が今の地図に無い
  | { code: 'TARGET_NOT_ON_MAP'; location: string | null; mapId: string } // 目的地が今の地図に無い
  | { code: 'NO_FREE_VEHICLE' }; // 空いている車両が無い

export interface Assignment {
  taskId: string;
  vehicleId: string;
  distance: number; // 出発地までの直線距離 [m]
}

export interface PlanResult {
  assignments: Assignment[];
  waiting: Map<string, PlanWaitingReason>; // 割り当てなかったタスク → 理由（並びは割り当てる順番）
}

/**
 * その車両に割り当てられない理由。割り当てられるなら null。
 * auto を渡したとき（自動割り当て）は、人なら判断できる場合も避ける：
 * 走行中・移動中・充電がたまっていない・別の地図にいる・telemetry が途切れている
 */
export function vehicleBlocker(v: PlanVehicle, ctx: BlockerContext, auto?: PlanContext): VehicleBlocker | null {
  if (v.status === VehicleStatus.OFFLINE) return { code: 'OFFLINE' };
  if (v.status === VehicleStatus.ERROR) return { code: 'ERROR' };
  if (ctx.emergencyVehicleIds.has(v.id)) return { code: 'EMERGENCY_LATCHED' };
  if (ctx.busyVehicleIds.has(v.id)) return { code: 'BUSY' };
  if (ctx.manualVehicleIds.has(v.id)) return { code: 'MANUAL_DRIVING' };
  if (v.batteryLevel < ctx.battMin) return { code: 'BATTERY_BELOW_MIN', battMin: ctx.battMin };
  if (!auto) return null;

  const age = v.lastHeartbeat ? auto.now.getTime() - v.lastHeartbeat.getTime() : Infinity;
  if (age > auto.heartbeatMaxAgeMs) return { code: 'HEARTBEAT_STALE' };
  if (v.status === VehicleStatus.RUNNING || auto.movingVehicleIds.has(v.id)) return { code: 'MOVING' };
  if (v.status === VehicleStatus.CHARGING && v.batteryLevel < auto.battWarn) return { code: 'CHARGING_BELOW_WARN', battWarn: auto.battWarn };
  // 地図を知らせてこない車両（ラズパイだけで動かしているときなど）は、今の地図にいるものとみなす
  if (v.currentMapId && v.currentMapId !== auto.activeMapId) return { code: 'OTHER_MAP', mapId: v.currentMapId };
  return null;
}

/** 割り当てる順番：優先度の高い順 → 予定日時の早い順（無いものは後）→ 作成の古い順 */
export function compareTasks(a: PlanTask, b: PlanTask): number {
  if (a.priority !== b.priority) return b.priority - a.priority;
  const sa = a.scheduledAt?.getTime() ?? Infinity;
  const sb = b.scheduledAt?.getTime() ?? Infinity;
  if (sa !== sb) return sa - sb;
  return a.createdAt.getTime() - b.createdAt.getTime();
}

/**
 * 割り当て待ちのタスクを順番に見て、空いている車両のうち出発地に一番近い（直線距離）1台に渡す。
 * 距離が同じなら電池が多い方。1台に渡すのは1タスクまで（同じ回の中で使った車両は外す）
 */
export function planAssignments(tasks: PlanTask[], vehicles: PlanVehicle[], ctx: PlanContext): PlanResult {
  const waiting = new Map<string, PlanWaitingReason>();
  const assignments: Assignment[] = [];
  const free = vehicles.filter((v) => !vehicleBlocker(v, ctx, ctx));

  for (const t of [...tasks].sort(compareTasks)) {
    if (t.scheduledAt && t.scheduledAt.getTime() > ctx.now.getTime()) {
      waiting.set(t.id, { code: 'SCHEDULED_LATER' });
      continue;
    }
    const start = ctx.resolve(t.startLocation);
    if (!start) {
      waiting.set(t.id, { code: 'START_NOT_ON_MAP', location: t.startLocation, mapId: ctx.activeMapId });
      continue;
    }
    if (!ctx.resolve(t.targetLocation)) {
      waiting.set(t.id, { code: 'TARGET_NOT_ON_MAP', location: t.targetLocation, mapId: ctx.activeMapId });
      continue;
    }

    let best: PlanVehicle | null = null;
    let bestDist = Infinity;
    for (const v of free) {
      const d = Math.hypot(v.currentX - start.x, v.currentY - start.y);
      if (d < bestDist || (d === bestDist && best && v.batteryLevel > best.batteryLevel)) {
        best = v;
        bestDist = d;
      }
    }
    if (!best) {
      waiting.set(t.id, { code: 'NO_FREE_VEHICLE' });
      continue;
    }
    assignments.push({ taskId: t.id, vehicleId: best.id, distance: bestDist });
    free.splice(free.indexOf(best), 1);
  }
  return { assignments, waiting };
}
