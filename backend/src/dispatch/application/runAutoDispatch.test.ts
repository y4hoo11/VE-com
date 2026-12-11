// dispatch/application/runAutoDispatch.test.ts（npm test -w backend）
// 自動割り当てのユースケースと、割り当ての書き込み（assignTask）の主な分かれ道を、ポートを偽物に差し替えて確かめる（docs/architecture.md の 11章の表）。
// 割り当ての決め方そのものは packages/domain、外から見た動きはシナリオのテスト（test/scenarios/dispatch/auto-assign.test.ts）
import { expect, test } from 'vitest';
import { makeAssignTask } from './assignTask';
import { makeRunAutoDispatch } from './runAutoDispatch';
import { FakeWorld, eventTypes, taskRecord, vehicleRecord } from './fakes.testing';

const setup = () => {
  const w = new FakeWorld();
  const assignTask = makeAssignTask({ uow: w.uow, commands: w.vehicleCommands, vehicleLog: w.vehicleLog, logger: w.logger });
  const run = makeRunAutoDispatch({
    reader: w.reader,
    settings: w.settings,
    conditions: w.conditions,
    waypoints: w.waypoints,
    commands: w.vehicleCommands,
    vehicleLog: w.vehicleLog,
    clock: w.clock,
    logger: w.logger,
    assignTask,
  });
  return { w, run, assignTask };
};

test('設定が OFF なら何も読まずに終わる', async () => {
  const { w, run } = setup();
  w.autoEnabled = false;
  w.add(vehicleRecord({ id: 'A' }), taskRecord({ id: 'X' }));
  expect(await run()).toMatchObject({ enabled: false, assigned: 0, waiting: new Map() });
});

test('一番近い車両に割り当て、命令を送り、根拠を履歴と記録に残す', async () => {
  const { w, run } = setup();
  w.add(vehicleRecord({ id: 'far', currentX: 10 }), vehicleRecord({ id: 'near', currentX: 5 }), taskRecord({ id: 'X' }));
  const r = await run();
  expect(r).toMatchObject({ enabled: true, assigned: 1, again: false });
  expect(w.tasks.get('X')).toMatchObject({ status: 'ASSIGNED', assignedVehicleId: 'near' });
  expect(w.vehicles.get('near')!.status).toBe('RUNNING');
  expect(w.commands).toEqual([{ vehicleId: 'near', command: 'TASK_ASSIGN', taskId: 'X' }]);
  expect(w.histories[0].event).toEqual({ kind: 'ASSIGNED', source: 'auto', vehicleId: 'near', basis: { startLocation: 'Dock-A', distanceM: 5, batteryLevel: 80 } });
  expect(eventTypes(r.events)).toEqual(['VehicleStatusChanged', 'TasksChanged']);
});

test('通信網につながっていなければ、割り当てずに理由を付けて待つ', async () => {
  const { w, run } = setup();
  w.connected = false;
  w.add(vehicleRecord({ id: 'A' }), taskRecord({ id: 'X' }));
  const r = await run();
  expect(r.waiting.get('X')).toEqual({ code: 'BROKER_DISCONNECTED' });
  expect(w.commands).toEqual([]);
});

test('書き込む前にタスクが取り消されていたら、割り当てずに決め直しを頼む', async () => {
  const { w, run } = setup();
  w.add(vehicleRecord({ id: 'A' }), taskRecord({ id: 'X' }));
  w.beforeTx = () => w.tasks.set('X', { ...w.tasks.get('X')!, status: 'CANCELLED' });
  const r = await run();
  expect(r).toMatchObject({ assigned: 0, again: true });
  expect(r.waiting.get('X')).toEqual({ code: 'REPLANNING' });
  expect(w.commands).toEqual([]);
});

test('書き込みに失敗したら、記録に残して待たせる（ほかのタスクは続ける）', async () => {
  const { w, run } = setup();
  w.add(vehicleRecord({ id: 'A' }), taskRecord({ id: 'X' }));
  w.failWrites = true;
  const r = await run();
  expect(r.waiting.get('X')).toEqual({ code: 'ASSIGN_FAILED' });
  expect(w.logs.map((l) => l.event.kind)).toEqual(['AUTO_ASSIGN_FAILED']);
  expect(w.vehicles.get('A')!.status).toBe('IDLE');
});

test('割り当ての書き込みは、車両をロックしたあとの最新の車両で確かめ直す', async () => {
  const { w, assignTask } = setup();
  w.add(vehicleRecord({ id: 'A' }), taskRecord({ id: 'X' }));
  const r = await assignTask({ taskId: 'X', vehicleId: 'A', source: 'manual', check: () => ({ code: 'ERROR' }) });
  expect(r).toEqual({ ok: false, conflict: { code: 'VEHICLE_BLOCKED', blocker: { code: 'ERROR' } } });
  expect(w.locks).toEqual(['vehicle:A']);
  expect(w.tasks.get('X')!.status).toBe('PENDING');
});

test('ほかのタスクの担当中の車両には、割り当ての書き込みをしない', async () => {
  const { w, assignTask } = setup();
  w.add(vehicleRecord({ id: 'A' }), taskRecord({ id: 'Y', status: 'ASSIGNED', assignedVehicleId: 'A' }), taskRecord({ id: 'X' }));
  expect(await assignTask({ taskId: 'X', vehicleId: 'A', source: 'manual' })).toEqual({ ok: false, conflict: { code: 'VEHICLE_BLOCKED', blocker: { code: 'BUSY' } } });
});

test('途中で例外になっても、設定の ON/OFF は先に知らせる', async () => {
  const { w, run } = setup();
  w.reader.pendingAutoAssignTasks = async () => Promise.reject(new Error('読めない'));
  let enabled: boolean | null = null;
  await expect(run({ onEnabled: (e) => (enabled = e) })).rejects.toThrow('読めない');
  expect(enabled).toBe(true);
});

test('割り当てたあと車両の記録に失敗しても、割り当てのイベントは返す', async () => {
  const { w, assignTask } = setup();
  w.vehicleLog.record = async () => Promise.reject(new Error('記録の失敗'));
  w.add(vehicleRecord({ id: 'A' }), taskRecord({ id: 'X' }));
  const r = await assignTask({ taskId: 'X', vehicleId: 'A', source: 'manual' });
  if (!r.ok) throw new Error(r.conflict.code);
  expect(eventTypes(r.events)).toEqual(['VehicleStatusChanged', 'TasksChanged']);
  expect(w.commands).toEqual([{ vehicleId: 'A', command: 'TASK_ASSIGN', taskId: 'X' }]);
  expect(w.errors).toHaveLength(1);
});

test('稼働時間帯の外では割り当てず、待ちの理由に稼働時間帯を入れる（SETTINGS-105）', async () => {
  const { w, run } = setup();
  w.operatingHours = { allDay: false, start: 8 * 60, end: 18 * 60, text: '08:00〜18:00' };
  w.clock.now = () => new Date(2026, 11, 2, 18, 30);
  w.add(vehicleRecord({ id: 'A' }), taskRecord({ id: 'X' }));
  const r = await run();
  expect(r).toMatchObject({ enabled: true, assigned: 0, waiting: new Map([['X', { code: 'OUTSIDE_OPERATING_HOURS', hours: '08:00〜18:00' }]]) });
  expect(w.tasks.get('X')!.status).toBe('PENDING');

  w.clock.now = () => new Date(2026, 11, 2, 8, 0);
  expect(await run()).toMatchObject({ assigned: 1 });
});
