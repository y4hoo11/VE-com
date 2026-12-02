// dispatch/assignment.test.ts（npm test -w @ve-con/domain）
import { expect, test } from 'vitest';
import { VehicleStatus } from './vehicle.js';
import { planAssignments, vehicleBlocker, type PlanContext, type PlanTask, type PlanVehicle, type VehicleBlocker } from './assignment.js';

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

test('出発地に一番近い空き車両に割り当てる', () => {
  const t = task({ startLocation: 'Dock-B' });
  const r = planAssignments([t], [veh('near-A', 1, 0), veh('near-B', 9, 0)], ctx());
  expect(r.assignments.map((a) => a.vehicleId)).toEqual(['near-B']);
  expect(r.assignments[0].distance).toBe(1);
});

test('DISPATCH-003 距離も電池も同じなら、車両の一覧で先に来た方に割り当てる', () => {
  const batteryPct = 80;
  const distanceM = 5;
  const vehicles = [veh('first', 0, distanceM, { batteryLevel: batteryPct }), veh('second', 0, -distanceM, { batteryLevel: batteryPct })];
  // 一覧の順番を入れ替えると、選ばれる車両も入れ替わる（一覧の順番だけで決まる）
  expect(planAssignments([task()], vehicles, ctx()).assignments[0].vehicleId).toBe('first');
  expect(planAssignments([task()], [...vehicles].reverse(), ctx()).assignments[0].vehicleId).toBe('second');
});

test('優先度の高いタスクから、近い車両を取っていく。1台に1タスクまで', () => {
  const low = task({ priority: 1 });
  const high = task({ priority: 5 });
  const r = planAssignments([low, high], [veh('far', 9, 0), veh('near', 1, 0)], ctx());
  expect(r.assignments.map((a) => [a.taskId, a.vehicleId])).toEqual([
    [high.id, 'near'],
    [low.id, 'far'],
  ]);
});

test('車両が足りないタスクは「空いている車両がありません」で待つ', () => {
  const a = task({ priority: 5 });
  const b = task({ priority: 1 });
  const r = planAssignments([a, b], [veh('only', 0, 0)], ctx());
  expect(r.assignments).toHaveLength(1);
  expect(r.waiting.get(b.id)).toEqual({ code: 'NO_FREE_VEHICLE' });
});

test('予定日時がまだのタスクは割り当てない', () => {
  const later = task({ scheduledAt: new Date(NOW.getTime() + 60_000) });
  const due = task({ scheduledAt: new Date(NOW.getTime() - 1) });
  const r = planAssignments([later, due], [veh('v1', 0, 0), veh('v2', 1, 1)], ctx());
  expect(r.assignments.map((a) => a.taskId)).toEqual([due.id]);
  expect(r.waiting.get(later.id)).toEqual({ code: 'SCHEDULED_LATER' });
});

test('同じ優先度なら、予定日時の早い順 → 作成の古い順', () => {
  const plain = task();
  const scheduled = task({ scheduledAt: new Date(NOW.getTime() - 1000) });
  const r = planAssignments([plain, scheduled], [veh('v1', 0, 0)], ctx());
  expect(r.assignments[0].taskId).toBe(scheduled.id);
});

test('地図に無い地点のタスクは理由を付けて待つ', () => {
  const t = task({ startLocation: 'Nowhere' });
  const r = planAssignments([t], [veh('v1', 0, 0)], ctx());
  expect(r.assignments).toHaveLength(0);
  expect(r.waiting.get(t.id)).toEqual({ code: 'START_NOT_ON_MAP', location: 'Nowhere', mapId: 'demo_map' });
});

test('出発地・目的地が未設定のタスクは、未設定（null）のまま理由に入れる', () => {
  const noStart = task({ startLocation: null });
  const noTarget = task({ targetLocation: null });
  const r = planAssignments([noStart, noTarget], [veh('v1', 0, 0)], ctx());
  expect(r.waiting.get(noStart.id)).toEqual({ code: 'START_NOT_ON_MAP', location: null, mapId: 'demo_map' });
  expect(r.waiting.get(noTarget.id)).toEqual({ code: 'TARGET_NOT_ON_MAP', location: null, mapId: 'demo_map' });
});

test('距離が同じなら電池の多い車両', () => {
  const r = planAssignments([task()], [veh('low', 1, 0, { batteryLevel: 40 }), veh('high', -1, 0, { batteryLevel: 90 })], ctx());
  expect(r.assignments[0].vehicleId).toBe('high');
});

test('自動割り当てでは使わない車両', () => {
  const c = ctx({ busyVehicleIds: new Set(['busy']), manualVehicleIds: new Set(['manual']), movingVehicleIds: new Set(['goto']), emergencyVehicleIds: new Set(['estop']) });
  const cases: [PlanVehicle, VehicleBlocker][] = [
    [veh('off', 0, 0, { status: VehicleStatus.OFFLINE }), { code: 'OFFLINE' }],
    [veh('err', 0, 0, { status: VehicleStatus.ERROR }), { code: 'ERROR' }],
    [veh('busy', 0, 0), { code: 'BUSY' }],
    [veh('manual', 0, 0), { code: 'MANUAL_DRIVING' }],
    [veh('goto', 0, 0), { code: 'MOVING' }],
    [veh('run', 0, 0, { status: VehicleStatus.RUNNING }), { code: 'MOVING' }],
    [veh('empty', 0, 0, { batteryLevel: 19 }), { code: 'BATTERY_BELOW_MIN', battMin: 20 }],
    [veh('charging', 0, 0, { status: VehicleStatus.CHARGING, batteryLevel: 25 }), { code: 'CHARGING_BELOW_WARN', battWarn: 30 }],
    [veh('other-map', 0, 0, { currentMapId: 'warehouse_a' }), { code: 'OTHER_MAP', mapId: 'warehouse_a' }],
    [veh('estop', 0, 0), { code: 'EMERGENCY_LATCHED' }], // Web から止めた直後（DB はまだ IDLE）
    [veh('silent', 0, 0, { lastHeartbeat: new Date(NOW.getTime() - 4000) }), { code: 'HEARTBEAT_STALE' }],
    [veh('never', 0, 0, { lastHeartbeat: null }), { code: 'HEARTBEAT_STALE' }],
  ];
  for (const [v, why] of cases) expect(vehicleBlocker(v, c, c), v.id).toEqual(why);
});

test('充電中でも警告のしきい値以上なら使う。地図を知らせてこない車両も使う', () => {
  const c = ctx();
  expect(vehicleBlocker(veh('c', 0, 0, { status: VehicleStatus.CHARGING, batteryLevel: 30 }), c, c)).toBeNull();
  expect(vehicleBlocker(veh('nomap', 0, 0, { currentMapId: null }), c, c)).toBeNull();
});

test('手動の割り当てでも、緊急停止中の車両には割り当てない', () => {
  const c = ctx({ emergencyVehicleIds: new Set(['estop']) });
  expect(vehicleBlocker(veh('estop', 0, 0), c)).toEqual({ code: 'EMERGENCY_LATCHED' });
});

test('手動の割り当て（auto なし）では、走行中・充電中・別の地図・telemetry の途切れは止めない', () => {
  const c = ctx();
  expect(vehicleBlocker(veh('silent', 0, 0, { lastHeartbeat: null }), c)).toBeNull();
  expect(vehicleBlocker(veh('run', 0, 0, { status: VehicleStatus.RUNNING }), c)).toBeNull();
  expect(vehicleBlocker(veh('charging', 0, 0, { status: VehicleStatus.CHARGING, batteryLevel: 25 }), c)).toBeNull();
  expect(vehicleBlocker(veh('other-map', 0, 0, { currentMapId: 'warehouse_a' }), c)).toBeNull();
});

test('DISPATCH-053 自動割り当てなら避ける車両でも、手動なら割り当てられる', () => {
  // シナリオの Examples（車両は電池80%、タスクなし）。どれも自動割り当てでは避け、手動では止めない
  const c = ctx({ movingVehicleIds: new Set(['goto']) });
  const cases: PlanVehicle[] = [
    veh('goto', 0, 0, { status: VehicleStatus.RUNNING }), // 作業中（地点へ移動などの途中）
    veh('charging', 0, 0, { status: VehicleStatus.CHARGING, batteryLevel: 25 }), // 充電場所で待機、電池 25%（バッテリー警告 30% 未満）
    veh('other-map', 0, 0, { currentMapId: 'warehouse_a' }), // 別の地図にいる
    veh('quiet', 0, 0, { lastHeartbeat: new Date(NOW.getTime() - 4000) }), // 最後の定期報告から 4 秒（まだ通信断ではない）
  ];
  for (const v of cases) {
    assert.notEqual(vehicleBlocker(v, c, c), null, `${v.id} は自動割り当てでは避ける`);
    assert.equal(vehicleBlocker(v, c), null, `${v.id} は手動なら割り当てられる`);
  }
});
