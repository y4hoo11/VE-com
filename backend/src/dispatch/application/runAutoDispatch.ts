// dispatch/application/runAutoDispatch.ts
// 自動割り当てを1回走らせる：割り当て待ちのタスクを、出発地に一番近い空き車両へ割り当てる（spec/dispatch/auto-assign.feature）。
//   決め方 … domain の planAssignments（優先度の高い順、予定日時が来たものだけ、直線距離で一番近い車両）
//   ON/OFF … 設定「自動割り当て」（既定は OFF）。タスクごとに外すこともできる（autoAssign）
// いつ走らせるか（見回りのタイマー、きっかけ、同時に2つ走らせない排他）は、入口の dispatch/inbound/autoDispatchScheduler.ts が決める
import { isWithinOperatingHours, planAssignments, vehicleBlocker, type PlanContext, type PlanVehicle, type PlanWaitingReason } from '@ve-con/domain';
import type { AssignTask } from './assignTask';
import type { DispatchEvent } from './events';
import type { Clock, DispatchReader, DispatchSettings, Logger, VehicleCommands, VehicleConditions, VehicleLog, Waypoints } from './ports';

// これより長く telemetry が届いていない車両には自動で割り当てない（PC1 は 2Hz、ラズパイは 1Hz。オフライン判定は 5 秒）
export const HEARTBEAT_MAX_AGE_MS = 3000;

/** 割り当てなかったタスクの理由。決め方（domain）が決めるものと、このユースケースが決めるもの */
export type AutoWaitingReason =
  | PlanWaitingReason
  | { code: 'OUTSIDE_OPERATING_HOURS'; hours: string } // 設定「稼働時間帯」の外なので待つ（SETTINGS-105。hours は「08:00〜18:00」）
  | { code: 'BROKER_DISCONNECTED' } // 車両との通信網につながっていないので待つ（割り当ての命令が届かないため）
  | { code: 'REPLANNING' } // 手動の割り当て・取り消しと同時だった。次の回で決め直す
  | { code: 'ASSIGN_FAILED' }; // 書き込みに失敗した（開発者向けの記録を見る）

export interface AutoDispatchRun {
  enabled: boolean;
  assigned: number; // 割り当てた件数
  waiting: Map<string, AutoWaitingReason>; // 割り当てなかったタスク → 理由
  again: boolean; // 同時に起きた操作があったので、すぐにもう1回走らせてほしい
  events: DispatchEvent[];
}

/**
 * onEnabled … 設定「自動割り当て」を読んだらすぐ呼ぶ（途中で例外になっても、ON/OFF の表示を新しい値にするため）
 */
export type RunAutoDispatch = (observer?: { onEnabled(enabled: boolean): void }) => Promise<AutoDispatchRun>;

export interface RunAutoDispatchDeps {
  reader: DispatchReader;
  settings: DispatchSettings;
  conditions: VehicleConditions;
  waypoints: Waypoints;
  commands: VehicleCommands;
  vehicleLog: VehicleLog;
  clock: Clock;
  logger: Logger;
  assignTask: AssignTask;
}

export function makeRunAutoDispatch(deps: RunAutoDispatchDeps): RunAutoDispatch {
  const { reader, settings, conditions, waypoints, commands, vehicleLog, clock, logger, assignTask } = deps;
  const idle = (enabled: boolean, waiting = new Map<string, AutoWaitingReason>()): AutoDispatchRun => ({ enabled, assigned: 0, waiting, again: false, events: [] });

  return async (observer) => {
    const enabled = await settings.autoDispatchEnabled();
    observer?.onEnabled(enabled);
    if (!enabled) return idle(false);

    const tasks = await reader.pendingAutoAssignTasks();
    if (tasks.length === 0) return idle(true);
    // 稼働時間帯の外では割り当てない。実行中のタスクは止めない（SETTINGS-105・106）
    const hours = await settings.operatingHours();
    if (!hours.allDay && !isWithinOperatingHours(hours, clock.now())) return idle(true, new Map(tasks.map((t) => [t.id, { code: 'OUTSIDE_OPERATING_HOURS', hours: hours.text }])));
    // ブローカーにつながっていないと割り当ての命令が車両に届かないので、割り当てない
    if (!commands.isConnected()) return idle(true, new Map(tasks.map((t) => [t.id, { code: 'BROKER_DISCONNECTED' }])));

    const [vehicles, busyIds, thresholds, activeMapId] = await Promise.all([
      reader.vehicles(),
      reader.vehicleIdsWithActiveTasks(),
      settings.batteryThresholds(),
      settings.activeMapId(),
    ]);
    const ids = vehicles.map((v) => v.id);
    const ctx: PlanContext = {
      now: clock.now(),
      battMin: thresholds.battMin,
      battWarn: thresholds.battWarn,
      activeMapId,
      busyVehicleIds: new Set(busyIds),
      manualVehicleIds: new Set(ids.filter((id) => conditions.isManualDriving(id))),
      emergencyVehicleIds: new Set(ids.filter((id) => conditions.hasLatchedEmergency(id))),
      movingVehicleIds: new Set(ids.filter((id) => conditions.isMoving(id))),
      heartbeatMaxAgeMs: HEARTBEAT_MAX_AGE_MS,
      resolve: (name) => waypoints.find(activeMapId, name),
    };
    const plan = planAssignments(tasks, vehicles, ctx);
    const waiting = new Map<string, AutoWaitingReason>(plan.waiting);

    // 割り当てる直前（車両をロックしたあと）に、最新の車両と今の状態で確かめ直す。「ほかのタスクの担当中」は assignTask が見る
    const recheck = (id: string) => {
      const live: PlanContext = {
        ...ctx,
        now: clock.now(),
        busyVehicleIds: new Set(),
        manualVehicleIds: new Set(conditions.isManualDriving(id) ? [id] : []),
        emergencyVehicleIds: new Set(conditions.hasLatchedEmergency(id) ? [id] : []),
        movingVehicleIds: new Set(conditions.isMoving(id) ? [id] : []),
      };
      return (v: PlanVehicle) => vehicleBlocker(v, live, live);
    };

    let assigned = 0;
    let again = false;
    const events: DispatchEvent[] = [];
    for (const a of plan.assignments) {
      const t = tasks.find((x) => x.id === a.taskId)!;
      const v = vehicles.find((x) => x.id === a.vehicleId)!;
      const basis = { startLocation: t.startLocation, distanceM: a.distance, batteryLevel: v.batteryLevel };
      try {
        const r = await assignTask({ taskId: a.taskId, vehicleId: a.vehicleId, source: 'auto', basis, check: recheck(a.vehicleId) });
        if (r.ok) {
          assigned++;
          events.push(...r.events);
        } else {
          // 手動の割り当て・取り消しと同時だった。次の回で決め直す
          waiting.set(a.taskId, { code: 'REPLANNING' });
          again = true;
        }
      } catch (e) {
        logger.error({ event: 'AUTO_ASSIGN_FAILED', msg: `${a.taskId} を ${a.vehicleId} に自動で割り当てられなかった`, taskId: a.taskId, vehicleId: a.vehicleId, err: e });
        waiting.set(a.taskId, { code: 'ASSIGN_FAILED' });
        await vehicleLog.record(a.vehicleId, { kind: 'AUTO_ASSIGN_FAILED', title: t.title }).catch(() => {});
      }
    }
    return { enabled: true, assigned, waiting, again, events };
  };
}
