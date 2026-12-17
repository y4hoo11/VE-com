// dispatch/application/taskLifecycle.test.ts（npm test -w backend）
// 作成・再発行・状態の手動の変更と編集・手動の割り当て・車両からの進捗のユースケースの主な分かれ道を、ポートを偽物に差し替えて確かめる。
// 判断そのものは packages/domain（lifecycle.ts）、外から見た動きはシナリオのテスト（test/scenarios/dispatch/）
import { expect, test } from 'vitest';
import { makeAssignTask } from './assignTask';
import { makeAssignTaskManually } from './assignTaskManually';
import { makeCreateTask } from './createTask';
import { makeReissueTask } from './reissueTask';
import { makeTaskProgress, type TaskProgressReport } from './taskProgress';
import { taskListQuery } from './taskQueries';
import { makeUpdateTask } from './updateTask';
import { FakeWorld, NOW, eventTypes, taskRecord, vehicleRecord } from './fakes.testing';

// ---- 作成 ----

test('作成：割り当て待ちで作り、優先度を丸め、いないユーザーは作成者にしない', async () => {
  const w = new FakeWorld();
  const create = makeCreateTask({ uow: w.uow, reader: w.reader, settings: w.settings, waypoints: w.waypoints });
  const result = await create({ title: 'T', startLocation: null, targetLocation: null, priority: 9, scheduledAt: null, userId: 'ghost' });
  if (result.kind !== 'done') throw new Error(result.code);
  const { task, events } = result;
  expect(task).toMatchObject({ status: 'PENDING', priority: 5, autoAssign: true, createdByUserId: null });
  expect(w.histories).toEqual([{ taskId: task.id, status: 'PENDING', event: { kind: 'CREATED', actorName: '不明' } }]);
  expect(eventTypes(events)).toEqual(['TasksChanged', 'TaskCreated']);
});

test('作成：いるユーザーは作成者にする。自動割り当ての対象から外せる', async () => {
  const w = new FakeWorld();
  w.users.add('u1');
  const create = makeCreateTask({ uow: w.uow, reader: w.reader, settings: w.settings, waypoints: w.waypoints });
  const result = await create({ title: 'T', startLocation: null, targetLocation: null, priority: Number.NaN, scheduledAt: null, autoAssign: false, userId: 'u1' });
  expect(result.kind === 'done' && result.task).toMatchObject({ priority: 3, autoAssign: false, createdByUserId: 'u1' });
});

test('作成：断ったら、保存も履歴もイベントも無い', async () => {
  const w = new FakeWorld();
  const create = makeCreateTask({ uow: w.uow, reader: w.reader, settings: w.settings, waypoints: w.waypoints });
  const result = await create({ title: 'T', startLocation: 'Dock-A', targetLocation: 'Dock-Z', priority: 3, scheduledAt: null });
  expect(result).toEqual({ kind: 'reject', code: 'TARGET_NOT_ON_MAP', location: 'Dock-Z', mapId: 'demo_map' });
  expect(w.histories).toEqual([]);
});

// ---- 再発行 ----

const reissueSetup = () => {
  const w = new FakeWorld();
  return { w, reissue: makeReissueTask({ uow: w.uow, reader: w.reader }) };
};

test('再発行：失敗したタスクと同じ中身で、割り当て待ちの新しいタスクを作る', async () => {
  const { w, reissue } = reissueSetup();
  w.add(taskRecord({ id: 'X', status: 'FAILED', priority: 4, autoAssign: false }));
  const r = await reissue({ taskId: 'X', actor: { id: 'u1', username: 'オペ' } });
  if (r.kind !== 'done') throw new Error(r.kind);
  expect(r.task).toMatchObject({ status: 'PENDING', title: 'タスクX', priority: 4, autoAssign: false, createdByUserId: 'u1', reissuedFromTaskId: 'X' });
  expect(w.histories.map((h) => h.event)).toEqual([{ kind: 'REISSUED', sourceTitle: 'タスクX', actorName: 'オペ' }]);
  expect(eventTypes(r.events)).toEqual(['TasksChanged', 'TaskReissued']);
});

test('再発行：無い・再発行できない状態・もう再発行したものは断る', async () => {
  const { w, reissue } = reissueSetup();
  w.add(taskRecord({ id: 'P' }), taskRecord({ id: 'F', status: 'FAILED' }), taskRecord({ id: 'F2', status: 'PENDING', reissuedFromTaskId: 'F' }));
  expect(await reissue({ taskId: 'none', actor: null })).toEqual({ kind: 'not_found' });
  expect(await reissue({ taskId: 'P', actor: null })).toEqual({ kind: 'rejected', code: 'TASK_NOT_REISSUABLE' });
  expect(await reissue({ taskId: 'F', actor: null })).toEqual({ kind: 'rejected', code: 'ALREADY_REISSUED' });
});

test('再発行：確かめたあとに先を越されたら（一意の制約）、もう再発行したと断り、何も残さない', async () => {
  const { w, reissue } = reissueSetup();
  w.add(taskRecord({ id: 'F', status: 'CANCELLED' }));
  w.beforeTx = () => w.add(taskRecord({ id: 'other', reissuedFromTaskId: 'F' }));
  expect(await reissue({ taskId: 'F', actor: null })).toEqual({ kind: 'rejected', code: 'ALREADY_REISSUED' });
  expect(w.histories).toEqual([]);
});

// ---- 状態の手動の変更・編集 ----

const updateSetup = () => {
  const w = new FakeWorld();
  return { w, update: makeUpdateTask({ uow: w.uow, reader: w.reader, clock: w.clock, commands: w.vehicleCommands, cancelAck: { sent: () => {} } }) };
};

test('手で完了にすると、車両 → タスクの順にロックし、終了日時を入れ、作業中の車両を待機中に戻す', async () => {
  const { w, update } = updateSetup();
  w.add(vehicleRecord({ id: 'A', status: 'RUNNING' }), taskRecord({ id: 'X', status: 'IN_PROGRESS', assignedVehicleId: 'A' }));
  const r = await update({ taskId: 'X', content: {}, nextStatus: 'COMPLETED', actorName: 'オペ' });
  if (r.kind !== 'done') throw new Error(r.kind);
  expect(w.locks).toEqual(['vehicle:A', 'task:X']);
  expect(r.task).toMatchObject({ status: 'COMPLETED', completedAt: NOW });
  expect(w.vehicles.get('A')!.status).toBe('IDLE');
  expect(w.histories.map((h) => h.event)).toEqual([{ kind: 'STATUS_CHANGED', from: 'IN_PROGRESS', to: 'COMPLETED', actorName: 'オペ' }]);
  expect(eventTypes(r.events)).toEqual(['TasksChanged', 'VehicleStatusChanged', 'TaskUpdated']);
});

test('手で完了にしても、異常停止中の車両の状態は変えない（DISPATCH-103）', async () => {
  const { w, update } = updateSetup();
  w.add(vehicleRecord({ id: 'A', status: 'ERROR' }), taskRecord({ id: 'X', status: 'IN_PROGRESS', assignedVehicleId: 'A' }));
  const r = await update({ taskId: 'X', content: {}, nextStatus: 'COMPLETED', actorName: 'オペ' });
  if (r.kind !== 'done') throw new Error(r.kind);
  expect(w.vehicles.get('A')!.status).toBe('ERROR');
  expect(eventTypes(r.events)).toEqual(['TasksChanged', 'TaskUpdated']);
});

test('手で実行中にすると、始めた日時を入れる。車両はそのまま', async () => {
  const { w, update } = updateSetup();
  w.add(vehicleRecord({ id: 'A', status: 'RUNNING' }), taskRecord({ id: 'X', status: 'ASSIGNED', assignedVehicleId: 'A' }));
  const r = await update({ taskId: 'X', content: {}, nextStatus: 'IN_PROGRESS', actorName: 'オペ' });
  expect(r).toMatchObject({ kind: 'done', task: { status: 'IN_PROGRESS', startedAt: NOW } });
  expect(w.vehicles.get('A')!.status).toBe('RUNNING');
});

test('ほかのタスクを受け持っている車両は、手で終わらせても待機中に戻さない', async () => {
  const { w, update } = updateSetup();
  w.add(vehicleRecord({ id: 'A', status: 'RUNNING' }), taskRecord({ id: 'X', status: 'IN_PROGRESS', assignedVehicleId: 'A' }), taskRecord({ id: 'Y', status: 'ASSIGNED', assignedVehicleId: 'A' }));
  const r = await update({ taskId: 'X', content: {}, nextStatus: 'FAILED', actorName: 'オペ' });
  if (r.kind !== 'done') throw new Error(r.kind);
  expect(w.vehicles.get('A')!.status).toBe('RUNNING');
  expect(eventTypes(r.events)).toEqual(['TasksChanged', 'TaskUpdated']);
});

test('割り当て待ちの内容を編集すると、優先度を丸め、変えた項目を履歴に残す', async () => {
  const { w, update } = updateSetup();
  w.add(taskRecord({ id: 'X' }));
  const r = await update({ taskId: 'X', content: { title: '新', priority: 0 }, actorName: 'オペ' });
  expect(r).toMatchObject({ kind: 'done', task: { title: '新', priority: 1 } });
  expect(w.histories.map((h) => h.event)).toEqual([{ kind: 'EDITED', fields: ['title', 'priority'], actorName: 'オペ' }]);
});

test('編集できない・変えられない遷移・無いタスクは、何も書かずに断る', async () => {
  const { w, update } = updateSetup();
  w.add(taskRecord({ id: 'X', status: 'ASSIGNED', assignedVehicleId: null }), taskRecord({ id: 'P' }));
  expect(await update({ taskId: 'X', content: { title: '新' }, actorName: 'オペ' })).toEqual({ kind: 'rejected', code: 'TASK_NOT_EDITABLE' });
  expect(await update({ taskId: 'P', content: {}, nextStatus: 'COMPLETED', actorName: 'オペ' })).toEqual({ kind: 'rejected', code: 'BAD_TRANSITION', from: 'PENDING', to: 'COMPLETED' });
  expect(await update({ taskId: 'none', content: {}, nextStatus: 'COMPLETED', actorName: 'オペ' })).toEqual({ kind: 'not_found' });
  expect(w.histories).toEqual([]);
});

test('ロックする前に担当が変わっていたら、その車両をロックし直してからやり直す', async () => {
  const { w, update } = updateSetup();
  w.add(vehicleRecord({ id: 'A', status: 'RUNNING' }), vehicleRecord({ id: 'B', status: 'RUNNING' }), taskRecord({ id: 'X', status: 'IN_PROGRESS', assignedVehicleId: 'A' }));
  w.beforeTx = () => w.tasks.set('X', { ...w.tasks.get('X')!, assignedVehicleId: 'B' });
  const r = await update({ taskId: 'X', content: {}, nextStatus: 'COMPLETED', actorName: 'オペ' });
  expect(r.kind).toBe('done');
  expect(w.locks).toEqual(['vehicle:A', 'task:X', 'vehicle:B', 'task:X']);
  expect(w.vehicles.get('B')!.status).toBe('IDLE');
  expect(w.vehicles.get('A')!.status).toBe('RUNNING');
});

test('担当の車両が変わり続けたら、5回で諦めて例外にする（入口が 500 を返す）。何も書かない', async () => {
  const { w, update } = updateSetup();
  w.add(vehicleRecord({ id: 'A' }), vehicleRecord({ id: 'B' }), taskRecord({ id: 'X', status: 'IN_PROGRESS', assignedVehicleId: 'A' }));
  w.everyTx = () => {
    const t = w.tasks.get('X')!;
    w.tasks.set('X', { ...t, assignedVehicleId: t.assignedVehicleId === 'A' ? 'B' : 'A' });
  };
  await expect(update({ taskId: 'X', content: {}, nextStatus: 'COMPLETED', actorName: 'オペ' })).rejects.toThrow('変わり続けた');
  expect(w.locks.filter((l) => l.startsWith('vehicle:'))).toHaveLength(5);
  expect(w.histories).toEqual([]);
});

// ---- 手動の割り当て ----

const manualSetup = () => {
  const w = new FakeWorld();
  const assignTask = makeAssignTask({ uow: w.uow, commands: w.vehicleCommands, vehicleLog: w.vehicleLog, logger: w.logger });
  return { w, assign: makeAssignTaskManually({ reader: w.reader, settings: w.settings, conditions: w.conditions, assignTask, clock: w.clock }) };
};

test('手動の割り当て：空いている車両に割り当てる', async () => {
  const { w, assign } = manualSetup();
  w.add(vehicleRecord({ id: 'A' }), taskRecord({ id: 'X' }));
  const r = await assign({ taskId: 'X', vehicleId: 'A' });
  expect(r).toMatchObject({ kind: 'done', task: { status: 'ASSIGNED', assignedVehicleId: 'A' } });
});

test('手動の割り当て：無いもの・割り当て待ちでないもの・割り当てられない車両は断る', async () => {
  const { w, assign } = manualSetup();
  w.add(vehicleRecord({ id: 'A' }), vehicleRecord({ id: 'LOW', batteryLevel: 5 }), taskRecord({ id: 'X' }), taskRecord({ id: 'D', status: 'COMPLETED' }));
  expect(await assign({ taskId: 'none', vehicleId: 'none' })).toEqual({ kind: 'task_not_found' });
  expect(await assign({ taskId: 'X', vehicleId: 'none' })).toEqual({ kind: 'vehicle_not_found' });
  expect(await assign({ taskId: 'D', vehicleId: 'A' })).toEqual({ kind: 'task_not_pending' });
  expect(await assign({ taskId: 'X', vehicleId: 'LOW' })).toEqual({ kind: 'blocked', blocker: { code: 'BATTERY_BELOW_MIN', battMin: 20 } });
  w.conditions.isManualDriving = (id) => id === 'A';
  expect(await assign({ taskId: 'X', vehicleId: 'A' })).toEqual({ kind: 'blocked', blocker: { code: 'MANUAL_DRIVING' } });
});

test('手動の割り当て：稼働時間帯の外なら断る（SETTINGS-105）', async () => {
  const { w, assign } = manualSetup();
  w.operatingHours = { allDay: false, start: 8 * 60, end: 18 * 60, text: '08:00〜18:00' };
  w.clock.now = () => new Date(2026, 11, 2, 7, 59);
  w.add(vehicleRecord({ id: 'A' }), taskRecord({ id: 'X' }));
  expect(await assign({ taskId: 'X', vehicleId: 'A' })).toEqual({ kind: 'outside_operating_hours', hours: '08:00〜18:00' });
  expect(w.tasks.get('X')!.status).toBe('PENDING');
});

test('手動の割り当て：確かめたあとに別の割り当てが先に通ったら conflict', async () => {
  const { w, assign } = manualSetup();
  w.add(vehicleRecord({ id: 'A' }), taskRecord({ id: 'X' }));
  w.beforeTx = () => w.tasks.set('X', { ...w.tasks.get('X')!, status: 'CANCELLED' });
  expect(await assign({ taskId: 'X', vehicleId: 'A' })).toEqual({ kind: 'conflict', conflict: { code: 'TASK_NOT_PENDING' } });
});

// ---- 車両からの進捗 ----

const progressSetup = () => {
  const w = new FakeWorld();
  // 割り当て待ちに戻したタスクは無い（戻したあとの判断は、シナリオのテストの DISPATCH-028・029 が確かめる）
  const assignAck = { progressFromReturnedVehicle: async () => 'not_returned' as const };
  const cancelAck = { progressAfterAbort: async () => [] };
  return { w, progress: makeTaskProgress({ uow: w.uow, reader: w.reader, vehicleLog: w.vehicleLog, clock: w.clock, logger: w.logger, assignAck, cancelAck }) };
};
const report = (over: Partial<TaskProgressReport> = {}): TaskProgressReport => ({
  vehicleId: 'A',
  taskId: 'X',
  status: 'IN_PROGRESS',
  phase: 'TO_START',
  progress: 10,
  message: '',
  ...over,
});
const run = async (p: ReturnType<typeof progressSetup>['progress'], r: TaskProgressReport) => {
  const a = await p.accept(r);
  return a.kind === 'accepted' ? { accepted: eventTypes(a.events), recorded: eventTypes(await p.record(r, a.task)) } : null;
};

test('進捗：担当の車両からのものを受け付け、実行中にして始めた日時を入れ、同じ段階が続いたら書かない', async () => {
  const { w, progress } = progressSetup();
  w.add(taskRecord({ id: 'X', status: 'ASSIGNED', assignedVehicleId: 'A' }));
  expect(await run(progress, report())).toEqual({ accepted: ['TaskProgressReported'], recorded: ['TasksChanged'] });
  expect(w.tasks.get('X')).toMatchObject({ status: 'IN_PROGRESS', startedAt: NOW });
  expect(await run(progress, report({ progress: 50 }))).toEqual({ accepted: ['TaskProgressReported'], recorded: [] });
  expect(w.histories).toHaveLength(1);
  // 割り当て済みのタスクの最初の知らせで、受け取ったことも記録する（DISPATCH-025）
  expect(w.logs.map((l) => l.event.kind)).toEqual(['TASK_ACKNOWLEDGED', 'TASK_PROGRESS']);
});

test('進捗：終わったら終了日時を入れ、自動割り当てのやり直しを頼む', async () => {
  const { w, progress } = progressSetup();
  w.add(taskRecord({ id: 'X', status: 'IN_PROGRESS', assignedVehicleId: 'A' }));
  expect(await run(progress, report({ status: 'COMPLETED', phase: null }))).toEqual({ accepted: ['TaskProgressReported'], recorded: ['TasksChanged', 'TaskFinishedByVehicle'] });
  expect(w.tasks.get('X')).toMatchObject({ status: 'COMPLETED', completedAt: NOW });
});

test('進捗：担当でない車両・終わったタスク・無いタスクは無視する', async () => {
  const { w, progress } = progressSetup();
  w.add(taskRecord({ id: 'X', status: 'IN_PROGRESS', assignedVehicleId: 'B' }), taskRecord({ id: 'C', status: 'CANCELLED', assignedVehicleId: 'A' }));
  expect(await run(progress, report())).toBeNull();
  expect(await run(progress, report({ taskId: 'C' }))).toBeNull();
  expect(await run(progress, report({ taskId: 'none' }))).toBeNull();
});

test('進捗：読んだあとに取り消されていたら書かず、次の同じ進捗はもう一度書こうとする（DISPATCH-045）', async () => {
  const { w, progress } = progressSetup();
  w.add(taskRecord({ id: 'X', status: 'IN_PROGRESS', assignedVehicleId: 'A' }));
  const a = await progress.accept(report({ status: 'FAILED' }));
  if (a.kind !== 'accepted') throw new Error(a.kind);
  w.tasks.set('X', { ...w.tasks.get('X')!, status: 'CANCELLED' });
  expect(await progress.record(report({ status: 'FAILED' }), a.task)).toEqual([]);
  expect(w.tasks.get('X')!.status).toBe('CANCELLED');
  expect(w.histories).toEqual([]);
  expect(w.logs).toEqual([]);
});

// ---- 一覧 ----

test('一覧の絞り込み：進行中・終わったもの（新しい100件）・既定は取り消し済みを除く', () => {
  expect(taskListQuery({ view: 'active', includeCancelled: false })).toEqual({ statuses: ['PENDING', 'ASSIGNED', 'IN_PROGRESS'], order: 'newest' });
  expect(taskListQuery({ view: 'done', includeCancelled: false })).toEqual({ statuses: ['COMPLETED', 'FAILED', 'CANCELLED'], order: 'recentlyFinished', limit: 100 });
  expect(taskListQuery({ includeCancelled: false })).toEqual({ excludeStatus: 'CANCELLED', order: 'newest' });
  expect(taskListQuery({ includeCancelled: true })).toEqual({ order: 'newest' });
});
