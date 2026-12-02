// dispatch/assignment.scenarios.test.ts（npm test -w @ve-con/domain）
// spec/dispatch/auto-assign.feature のうち、割り当ての決め方に関わるシナリオ。理由はコードで確かめる（文にするのは backend の dispatch/wording.ts）
import { expect, test } from 'vitest';
import { VehicleStatus } from './vehicle.js';
import { planAssignments, vehicleBlocker, type PlanContext, type PlanTask, type PlanVehicle } from './assignment.js';

const NOW = new Date('2026-11-26T10:00:00Z');
const POINTS: Record<string, { x: number; y: number }> = {
  'Dock-A': { x: 0, y: 0 },
  'Dock-B': { x: 10, y: 0 },
  'Station-1': { x: 5, y: 5 },
};

const ctx = (over: Partial<PlanContext> = {}): PlanContext => ({
  now: NOW,
  battMin: 20,
  battWarn: 30,
  activeMapId: 'demo_map',
  busyVehicleIds: new Set(),
  manualVehicleIds: new Set(),
  emergencyVehicleIds: new Set(),
  movingVehicleIds: new Set(),
  heartbeatMaxAgeMs: 3000,
  resolve: (n) => (n ? POINTS[n] ?? null : null),
  ...over,
});

const veh = (id: string, x: number, y: number, over: Partial<PlanVehicle> = {}): PlanVehicle => ({
  id,
  status: VehicleStatus.IDLE,
  batteryLevel: 80,
  currentX: x,
  currentY: y,
  currentMapId: 'demo_map',
  lastHeartbeat: new Date(NOW.getTime() - 500),
  ...over,
});

let seq = 0;
const task = (over: Partial<PlanTask> = {}): PlanTask => ({
  id: `T${++seq}`,
  priority: 3,
  startLocation: 'Dock-A',
  targetLocation: 'Station-1',
  scheduledAt: null,
  createdAt: new Date(NOW.getTime() - 60_000 + seq),
  ...over,
});

const NO_FREE_VEHICLE = { code: 'NO_FREE_VEHICLE' };

// ---------------------------------------------------------------
// spec/dispatch/auto-assign.feature のシナリオ（値はシナリオと同じ）
// 地点: Dock-A (0, 0)、Dock-B (10, 0)。地図は demo_map。割り当てない電池残量 20%、バッテリー警告 30%
// ---------------------------------------------------------------

test('DISPATCH-001 空いている車両が複数いたら、出発地に一番近い車両に割り当てる', () => {
  const r = planAssignments([task({ startLocation: 'Dock-A', targetLocation: 'Dock-B' })], [veh('A', 10, 0), veh('B', 5, 0)], ctx());
  expect(r.assignments.map((a) => a.vehicleId)).toEqual(['B']);
  expect(r.assignments[0].distance).toBe(5); // 履歴の「Dock-A まで約 5.0 m」の元になる値
});

test('DISPATCH-002 距離が同じなら電池の多い車両を選ぶ', () => {
  const r = planAssignments([task()], [veh('A', 0, 5, { batteryLevel: 60 }), veh('B', 0, -5, { batteryLevel: 90 })], ctx());
  expect(r.assignments.map((a) => a.vehicleId)).toEqual(['B']);
});

test('DISPATCH-004 空いている車両がないときは待つ', () => {
  const t = task();
  const r = planAssignments([t], [veh('A', 0, 0, { status: VehicleStatus.ERROR })], ctx());
  expect(r.assignments).toHaveLength(0);
  expect(r.waiting.get(t.id)).toEqual(NO_FREE_VEHICLE);
});

test('DISPATCH-005 優先度の高いタスクから割り当てる', () => {
  const x = task({ priority: 1 });
  const y = task({ priority: 3 });
  const r = planAssignments([x, y], [veh('A', 0, 0)], ctx());
  expect(r.assignments.map((a) => a.taskId)).toEqual([y.id]);
  expect(r.waiting.get(x.id)).toEqual(NO_FREE_VEHICLE);
});

test('DISPATCH-006 優先度が同じなら、予定日時の無いタスクより、予定日時のあるタスクを先に割り当てる', () => {
  const x = task({ scheduledAt: null });
  const y = task({ scheduledAt: new Date(NOW.getTime() - 60_000) }); // 予定日時が過去
  const r = planAssignments([x, y], [veh('A', 0, 0)], ctx());
  expect(r.assignments.map((a) => a.taskId)).toEqual([y.id]);
});

test('DISPATCH-007 優先度も予定日時も同じなら、先に作ったタスクから割り当てる', () => {
  const x = task({ createdAt: new Date('2026-11-26T10:00:00+09:00') });
  const y = task({ createdAt: new Date('2026-11-26T09:00:00+09:00') });
  const r = planAssignments([x, y], [veh('A', 0, 0)], ctx());
  expect(r.assignments.map((a) => a.taskId)).toEqual([y.id]);
});

test('DISPATCH-008 1回の見回りでは、1台の車両にタスクを1つだけ割り当てる', () => {
  const x = task({ priority: 3 });
  const y = task({ priority: 1 });
  const r = planAssignments([x, y], [veh('A', 0, 0)], ctx());
  expect(r.assignments.map((a) => a.taskId)).toEqual([x.id]);
  expect(r.waiting.get(y.id)).toEqual(NO_FREE_VEHICLE);
});

test('DISPATCH-009 予定日時がまだ来ていないタスクは待つ', () => {
  const t = task({ scheduledAt: new Date(NOW.getTime() + 60 * 60_000) }); // 1時間後
  const r = planAssignments([t], [veh('A', 0, 0)], ctx());
  expect(r.assignments).toHaveLength(0);
  expect(r.waiting.get(t.id)).toEqual({ code: 'SCHEDULED_LATER' });
});

test('DISPATCH-010 出発地が今の地図に無いタスクは待つ', () => {
  const t = task({ startLocation: 'Station-9' });
  const r = planAssignments([t], [veh('A', 0, 0)], ctx());
  expect(r.assignments).toHaveLength(0);
  expect(r.waiting.get(t.id)).toEqual({ code: 'START_NOT_ON_MAP', location: 'Station-9', mapId: 'demo_map' });
});

test('DISPATCH-011 目的地が今の地図に無いタスクは待つ', () => {
  const t = task({ startLocation: 'Dock-A', targetLocation: 'Station-9' });
  const r = planAssignments([t], [veh('A', 0, 0)], ctx());
  expect(r.assignments).toHaveLength(0);
  expect(r.waiting.get(t.id)).toEqual({ code: 'TARGET_NOT_ON_MAP', location: 'Station-9', mapId: 'demo_map' });
});

test('DISPATCH-017 充電場所で待機していても、電池がバッテリー警告以上なら割り当てる', () => {
  const r = planAssignments([task()], [veh('A', 0, 0, { status: VehicleStatus.CHARGING, batteryLevel: 30 })], ctx());
  expect(r.assignments.map((a) => a.vehicleId)).toEqual(['A']);
});

test('DISPATCH-019 最後の定期報告から 3000 ミリ秒以内の車両だけに割り当てる', () => {
  const at = (ms: number) => [veh('A', 0, 0, { lastHeartbeat: new Date(NOW.getTime() - ms) })];
  expect(planAssignments([task()], at(3000), ctx()).assignments.map((a) => a.vehicleId)).toEqual(['A']);
  const t = task();
  const r = planAssignments([t], at(3001), ctx());
  expect(r.assignments).toHaveLength(0);
  expect(r.waiting.get(t.id)).toEqual(NO_FREE_VEHICLE);
});

test('DISPATCH-022 割り当て済み・実行中のタスクを持つ車両には、自動割り当てで割り当てない', () => {
  // 割り当て済み・実行中のタスクを持つ車両は、busyVehicleIds に入る（自動割り当てのユースケースが DB から集める）
  const r = planAssignments([task()], [veh('A', 0, 0)], ctx({ busyVehicleIds: new Set(['A']) }));
  expect(r.assignments).toHaveLength(0);
  // 手動の割り当てでも断る（API を通した確かめは backend/test/scenarios/dispatch/auto-assign.test.ts の DISPATCH-022）
  expect(vehicleBlocker(veh('A', 0, 0), ctx({ busyVehicleIds: new Set(['A']) }))).toEqual({ code: 'BUSY' });
});

// ---------------------------------------------------------------
// 変異テストで見つかった境目。人間に確かめてシナリオにした（DISPATCH-060〜062。docs/architecture.md の 17章）
// ---------------------------------------------------------------

test('DISPATCH-062 遠い車両は、電池が多くても選ばない', () => {
  const nearBattery = 40;
  const farBattery = 90;
  const nearDistanceM = 3;
  const r = planAssignments([task({ startLocation: 'Station-1', targetLocation: 'Dock-B' })], [veh('A', 5, 8, { batteryLevel: nearBattery }), veh('B', 5, -1, { batteryLevel: farBattery })], ctx());
  expect(r.assignments.map((a) => a.vehicleId)).toEqual(['A']);
  expect(r.assignments[0].distance).toBe(nearDistanceM);
});

test('DISPATCH-060 予定日時ちょうどになったら、割り当てる', () => {
  const t = task({ scheduledAt: new Date(NOW.getTime()) });
  const r = planAssignments([t], [veh('A', 0, 0)], ctx());
  expect(r.assignments.map((a) => a.vehicleId)).toEqual(['A']);
  expect(r.waiting.get(t.id)).toBeUndefined();
});

test('DISPATCH-061 充電場所にいなければ、電池がバッテリー警告未満でも、割り当てない電池残量以上なら割り当てる', () => {
  const batteryPct = 25; // 割り当てない電池残量 20% 以上、バッテリー警告 30% 未満
  const r = planAssignments([task()], [veh('A', 0, 0, { status: VehicleStatus.IDLE, batteryLevel: batteryPct })], ctx({ battMin: 20, battWarn: 30 }));
  expect(r.assignments.map((a) => a.vehicleId)).toEqual(['A']);
});

test('DISPATCH-051 電池が「割り当てない電池残量」ちょうど（20%）なら割り当てられる（「未満」は断る）', () => {
  const c = ctx();
  expect(vehicleBlocker(veh('A', 0, 0, { batteryLevel: 20 }), c)).toBeNull();
  expect(vehicleBlocker(veh('A', 0, 0, { batteryLevel: 20 }), c, c)).toBeNull();
  expect(vehicleBlocker(veh('A', 0, 0, { batteryLevel: 19 }), c)).toEqual({ code: 'BATTERY_BELOW_MIN', battMin: 20 });
});
