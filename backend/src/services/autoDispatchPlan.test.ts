// services/autoDispatchPlan.test.ts（npm test -w backend）
import { test } from 'vitest';
import assert from 'node:assert/strict';
import { VehicleStatus } from '@prisma/client';
import { planAssignments, vehicleBlocker, type PlanContext, type PlanTask, type PlanVehicle } from './autoDispatchPlan';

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
  assert.deepEqual(r.assignments.map((a) => a.vehicleId), ['near-B']);
  assert.equal(r.assignments[0].distance, 1);
});

test('DISPATCH-003 距離も電池も同じなら、車両の一覧で先に来た方に割り当てる', () => {
  const batteryPct = 80;
  const distanceM = 5;
  const vehicles = [veh('first', 0, distanceM, { batteryLevel: batteryPct }), veh('second', 0, -distanceM, { batteryLevel: batteryPct })];
  // 一覧の順番を入れ替えると、選ばれる車両も入れ替わる（一覧の順番だけで決まる）
  assert.equal(planAssignments([task()], vehicles, ctx()).assignments[0].vehicleId, 'first');
  assert.equal(planAssignments([task()], [...vehicles].reverse(), ctx()).assignments[0].vehicleId, 'second');
});

test('優先度の高いタスクから、近い車両を取っていく。1台に1タスクまで', () => {
  const low = task({ priority: 1 });
  const high = task({ priority: 5 });
  const r = planAssignments([low, high], [veh('far', 9, 0), veh('near', 1, 0)], ctx());
  assert.deepEqual(
    r.assignments.map((a) => [a.taskId, a.vehicleId]),
    [
      [high.id, 'near'],
      [low.id, 'far'],
    ],
  );
});

test('車両が足りないタスクは「空いている車両がありません」で待つ', () => {
  const a = task({ priority: 5 });
  const b = task({ priority: 1 });
  const r = planAssignments([a, b], [veh('only', 0, 0)], ctx());
  assert.equal(r.assignments.length, 1);
  assert.equal(r.waiting.get(b.id), '空いている車両がありません');
});

test('予定日時がまだのタスクは割り当てない', () => {
  const later = task({ scheduledAt: new Date(NOW.getTime() + 60_000) });
  const due = task({ scheduledAt: new Date(NOW.getTime() - 1) });
  const r = planAssignments([later, due], [veh('v1', 0, 0), veh('v2', 1, 1)], ctx());
  assert.deepEqual(r.assignments.map((a) => a.taskId), [due.id]);
  assert.equal(r.waiting.get(later.id), '予定日時になったら割り当てます');
});

test('同じ優先度なら、予定日時の早い順 → 作成の古い順', () => {
  const plain = task();
  const scheduled = task({ scheduledAt: new Date(NOW.getTime() - 1000) });
  const r = planAssignments([plain, scheduled], [veh('v1', 0, 0)], ctx());
  assert.equal(r.assignments[0].taskId, scheduled.id);
});

test('地図に無い地点のタスクは理由を付けて待つ', () => {
  const t = task({ startLocation: 'Nowhere' });
  const r = planAssignments([t], [veh('v1', 0, 0)], ctx());
  assert.equal(r.assignments.length, 0);
  assert.match(r.waiting.get(t.id)!, /出発地「Nowhere」/);
});

test('距離が同じなら電池の多い車両', () => {
  const r = planAssignments([task()], [veh('low', 1, 0, { batteryLevel: 40 }), veh('high', -1, 0, { batteryLevel: 90 })], ctx());
  assert.equal(r.assignments[0].vehicleId, 'high');
});

test('自動割り当てでは使わない車両', () => {
  const c = ctx({ busyVehicleIds: new Set(['busy']), manualVehicleIds: new Set(['manual']), movingVehicleIds: new Set(['goto']), emergencyVehicleIds: new Set(['estop']) });
  const cases: [PlanVehicle, RegExp][] = [
    [veh('off', 0, 0, { status: VehicleStatus.OFFLINE }), /オフライン/],
    [veh('err', 0, 0, { status: VehicleStatus.ERROR }), /異常/],
    [veh('busy', 0, 0), /別のタスク/],
    [veh('manual', 0, 0), /手動操縦/],
    [veh('goto', 0, 0), /移動中/],
    [veh('run', 0, 0, { status: VehicleStatus.RUNNING }), /移動中/],
    [veh('empty', 0, 0, { batteryLevel: 19 }), /電池残量が 20%/],
    [veh('charging', 0, 0, { status: VehicleStatus.CHARGING, batteryLevel: 25 }), /充電中/],
    [veh('other-map', 0, 0, { currentMapId: 'warehouse_a' }), /別の地図/],
    [veh('estop', 0, 0), /緊急停止中/], // Web から止めた直後（DB はまだ IDLE）
    [veh('silent', 0, 0, { lastHeartbeat: new Date(NOW.getTime() - 4000) }), /通信が途切れている/],
    [veh('never', 0, 0, { lastHeartbeat: null }), /通信が途切れている/],
  ];
  for (const [v, why] of cases) assert.match(vehicleBlocker(v, c, c) ?? '', why, v.id);
});

test('充電中でも警告のしきい値以上なら使う。地図を知らせてこない車両も使う', () => {
  const c = ctx();
  assert.equal(vehicleBlocker(veh('c', 0, 0, { status: VehicleStatus.CHARGING, batteryLevel: 30 }), c, c), null);
  assert.equal(vehicleBlocker(veh('nomap', 0, 0, { currentMapId: null }), c, c), null);
});

test('手動の割り当てでも、緊急停止中の車両には割り当てない', () => {
  const c = ctx({ emergencyVehicleIds: new Set(['estop']) });
  assert.equal(vehicleBlocker(veh('estop', 0, 0), c), '緊急停止中');
});

test('手動の割り当て（auto なし）では、走行中・充電中・別の地図・telemetry の途切れは止めない', () => {
  const c = ctx();
  assert.equal(vehicleBlocker(veh('silent', 0, 0, { lastHeartbeat: null }), c), null);
  assert.equal(vehicleBlocker(veh('run', 0, 0, { status: VehicleStatus.RUNNING }), c), null);
  assert.equal(vehicleBlocker(veh('charging', 0, 0, { status: VehicleStatus.CHARGING, batteryLevel: 25 }), c), null);
  assert.equal(vehicleBlocker(veh('other-map', 0, 0, { currentMapId: 'warehouse_a' }), c), null);
});

// ---------------------------------------------------------------
// spec/dispatch/auto-assign.feature のシナリオ（値はシナリオと同じ）
// 地点: Dock-A (0, 0)、Dock-B (10, 0)。地図は demo_map。割り当てない電池残量 20%、バッテリー警告 30%
// ---------------------------------------------------------------

test('DISPATCH-001 空いている車両が複数いたら、出発地に一番近い車両に割り当てる', () => {
  const r = planAssignments([task({ startLocation: 'Dock-A', targetLocation: 'Dock-B' })], [veh('A', 10, 0), veh('B', 5, 0)], ctx());
  assert.deepEqual(r.assignments.map((a) => a.vehicleId), ['B']);
  assert.equal(r.assignments[0].distance, 5); // 履歴の「Dock-A まで約 5.0 m」の元になる値
});

test('DISPATCH-002 距離が同じなら電池の多い車両を選ぶ', () => {
  const r = planAssignments([task()], [veh('A', 0, 5, { batteryLevel: 60 }), veh('B', 0, -5, { batteryLevel: 90 })], ctx());
  assert.deepEqual(r.assignments.map((a) => a.vehicleId), ['B']);
});

test('DISPATCH-004 空いている車両がないときは待つ', () => {
  const t = task();
  const r = planAssignments([t], [veh('A', 0, 0, { status: VehicleStatus.ERROR })], ctx());
  assert.equal(r.assignments.length, 0);
  assert.equal(r.waiting.get(t.id), '空いている車両がありません');
});

test('DISPATCH-005 優先度の高いタスクから割り当てる', () => {
  const x = task({ priority: 1 });
  const y = task({ priority: 3 });
  const r = planAssignments([x, y], [veh('A', 0, 0)], ctx());
  assert.deepEqual(r.assignments.map((a) => a.taskId), [y.id]);
  assert.equal(r.waiting.get(x.id), '空いている車両がありません');
});

test('DISPATCH-006 優先度が同じなら、予定日時の無いタスクより、予定日時のあるタスクを先に割り当てる', () => {
  const x = task({ scheduledAt: null });
  const y = task({ scheduledAt: new Date(NOW.getTime() - 60_000) }); // 予定日時が過去
  const r = planAssignments([x, y], [veh('A', 0, 0)], ctx());
  assert.deepEqual(r.assignments.map((a) => a.taskId), [y.id]);
});

test('DISPATCH-007 優先度も予定日時も同じなら、先に作ったタスクから割り当てる', () => {
  const x = task({ createdAt: new Date('2026-11-26T10:00:00+09:00') });
  const y = task({ createdAt: new Date('2026-11-26T09:00:00+09:00') });
  const r = planAssignments([x, y], [veh('A', 0, 0)], ctx());
  assert.deepEqual(r.assignments.map((a) => a.taskId), [y.id]);
});

test('DISPATCH-008 1回の見回りでは、1台の車両にタスクを1つだけ割り当てる', () => {
  const x = task({ priority: 3 });
  const y = task({ priority: 1 });
  const r = planAssignments([x, y], [veh('A', 0, 0)], ctx());
  assert.deepEqual(r.assignments.map((a) => a.taskId), [x.id]);
  assert.equal(r.waiting.get(y.id), '空いている車両がありません');
});

test('DISPATCH-009 予定日時がまだ来ていないタスクは待つ', () => {
  const t = task({ scheduledAt: new Date(NOW.getTime() + 60 * 60_000) }); // 1時間後
  const r = planAssignments([t], [veh('A', 0, 0)], ctx());
  assert.equal(r.assignments.length, 0);
  assert.equal(r.waiting.get(t.id), '予定日時になったら割り当てます');
});

test('DISPATCH-010 出発地が今の地図に無いタスクは待つ', () => {
  const t = task({ startLocation: 'Station-9' });
  const r = planAssignments([t], [veh('A', 0, 0)], ctx());
  assert.equal(r.assignments.length, 0);
  assert.equal(r.waiting.get(t.id), '出発地「Station-9」が地図 demo_map にありません');
});

test('DISPATCH-011 目的地が今の地図に無いタスクは待つ', () => {
  const t = task({ startLocation: 'Dock-A', targetLocation: 'Station-9' });
  const r = planAssignments([t], [veh('A', 0, 0)], ctx());
  assert.equal(r.assignments.length, 0);
  assert.equal(r.waiting.get(t.id), '目的地「Station-9」が地図 demo_map にありません');
});

test('DISPATCH-017 充電場所で待機していても、電池がバッテリー警告以上なら割り当てる', () => {
  const r = planAssignments([task()], [veh('A', 0, 0, { status: VehicleStatus.CHARGING, batteryLevel: 30 })], ctx());
  assert.deepEqual(r.assignments.map((a) => a.vehicleId), ['A']);
});

test('DISPATCH-019 最後の定期報告から 3000 ミリ秒以内の車両だけに割り当てる', () => {
  const at = (ms: number) => [veh('A', 0, 0, { lastHeartbeat: new Date(NOW.getTime() - ms) })];
  assert.deepEqual(planAssignments([task()], at(3000), ctx()).assignments.map((a) => a.vehicleId), ['A']);
  const t = task();
  const r = planAssignments([t], at(3001), ctx());
  assert.equal(r.assignments.length, 0);
  assert.equal(r.waiting.get(t.id), '空いている車両がありません');
});

test('DISPATCH-022 割り当て済み・実行中のタスクを持つ車両には、自動割り当てで割り当てない', () => {
  // 割り当て済み・実行中のタスクを持つ車両は、busyVehicleIds に入る（autoDispatchService が DB から集める）
  const r = planAssignments([task()], [veh('A', 0, 0)], ctx({ busyVehicleIds: new Set(['A']) }));
  assert.equal(r.assignments.length, 0);
  // 手動の割り当てでも断る（書き込む直前の確かめ直しは dispatchService.test.ts）
  assert.match(vehicleBlocker(veh('A', 0, 0), ctx({ busyVehicleIds: new Set(['A']) })) ?? '', /別のタスクを実行中/);
});
