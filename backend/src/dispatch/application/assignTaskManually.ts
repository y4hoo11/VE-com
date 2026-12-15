// dispatch/application/assignTaskManually.ts
// 手動の割り当て（POST /api/tasks/assign。spec/dispatch/task-lifecycle.feature の DISPATCH-050〜056）。
// 割り当てる前に、タスクと車両の状態を確かめ（画面の候補と同じ条件。domain の vehicleBlocker）、
// 割り当ての書き込みは assignTask（自動割り当てと同じ。ロックしたあとの最新の車両で確かめ直す）
import { isWithinOperatingHours, TaskStatus, vehicleBlocker, type BlockerContext, type VehicleBlocker } from '@ve-con/domain';
import type { AssignConflict, AssignTask } from './assignTask';
import type { DispatchEvent } from './events';
import type { Clock, DispatchReader, DispatchSettings, TaskRecord, VehicleConditions } from './ports';

export type AssignTaskManuallyResult =
  | { kind: 'task_not_found' }
  | { kind: 'vehicle_not_found' }
  | { kind: 'task_not_pending' }
  /** 設定「稼働時間帯」の外（SETTINGS-105。hours は「08:00〜18:00」） */
  | { kind: 'outside_operating_hours'; hours: string }
  | { kind: 'blocked'; blocker: VehicleBlocker }
  /** 確かめたあとに、別の割り当て・中止が先に通った */
  | { kind: 'conflict'; conflict: AssignConflict }
  | { kind: 'done'; task: TaskRecord; events: DispatchEvent[] };

export type AssignTaskManually = (input: { taskId: string; vehicleId: string }) => Promise<AssignTaskManuallyResult>;

export interface AssignTaskManuallyDeps {
  reader: DispatchReader;
  settings: DispatchSettings;
  conditions: VehicleConditions;
  assignTask: AssignTask;
  clock: Clock;
}

export function makeAssignTaskManually({ reader, settings, conditions, assignTask, clock }: AssignTaskManuallyDeps): AssignTaskManually {
  return async ({ taskId, vehicleId }) => {
    const [task, vehicle, { battMin }] = await Promise.all([reader.findTask(taskId), reader.findVehicle(vehicleId), settings.batteryThresholds()]);
    if (!task) return { kind: 'task_not_found' };
    if (!vehicle) return { kind: 'vehicle_not_found' };
    if (task.status !== TaskStatus.PENDING) return { kind: 'task_not_pending' };
    // 稼働時間帯の外では、手動でも割り当てない（SETTINGS-105）
    const hours = await settings.operatingHours();
    if (!hours.allDay && !isWithinOperatingHours(hours, clock.now())) return { kind: 'outside_operating_hours', hours: hours.text };

    // 割り当てられない理由（自動割り当てと同じ判定。手動なので、自動割り当てだけが避ける車両は避けない）
    const busy = (await reader.countActiveForVehicle(vehicleId)) > 0;
    const context = (busyIds: string[]): BlockerContext => ({
      battMin,
      busyVehicleIds: new Set(busyIds),
      manualVehicleIds: new Set(conditions.isManualDriving(vehicleId) ? [vehicleId] : []),
      emergencyVehicleIds: new Set(conditions.hasLatchedEmergency(vehicleId) ? [vehicleId] : []),
    });
    const blocker = vehicleBlocker(vehicle, context(busy ? [vehicleId] : []));
    if (blocker) return { kind: 'blocked', blocker };

    // 「ほかのタスクの担当中」は assignTask の中で確かめるので、ここでは空にして渡す
    const result = await assignTask({ taskId, vehicleId, source: 'manual', check: (fresh) => vehicleBlocker(fresh, context([])) });
    if (!result.ok) return { kind: 'conflict', conflict: result.conflict };
    return { kind: 'done', task: result.task, events: result.events };
  };
}
