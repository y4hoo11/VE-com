// dispatch/application/cancelTask.test.ts（npm test -w backend）
// 取り消しのユースケースの主な分かれ道を、ポートを偽物に差し替えて確かめる（docs/architecture.md の 11章の表）。
// 外から見た動き（応答・命令・DB・画面への知らせ）は、シナリオのテスト（test/scenarios/dispatch/cancel-task.test.ts）が確かめる
import { expect, test } from 'vitest';
import { makeCancelTask } from './cancelTask';
import { FakeWorld, NOW, eventTypes, taskRecord, vehicleRecord } from './fakes.testing';

const setup = () => {
  const w = new FakeWorld();
  const cancelTask = makeCancelTask({ uow: w.uow, reader: w.reader, commands: w.vehicleCommands, vehicleLog: w.vehicleLog, clock: w.clock, logger: w.logger, cancelAck: { sent: () => {} } });
  return { w, cancelTask };
};

test('割り当て待ちのタスクは、車両に何も送らずに取り消す。終了日時は時計の時刻', async () => {
  const { w, cancelTask } = setup();
  w.add(taskRecord({ id: 'X' }));
  const r = await cancelTask({ taskId: 'X', actorName: 'オペ' });
  expect(r).toMatchObject({ kind: 'done', decision: 'cancel', commandedVehicleId: null });
  expect(w.tasks.get('X')).toMatchObject({ status: 'CANCELLED', completedAt: NOW });
  expect(w.histories.map((h) => h.event.kind)).toEqual(['CANCELLED']);
  expect(w.commands).toEqual([]);
  expect(w.locks).toEqual(['task:X']);
  if (r.kind === 'done') expect(eventTypes(r.events)).toEqual(['TasksChanged']);
});

test('割り当て済みのタスクは中止し、車両 → タスクの順にロックして、車両を待機中に戻す', async () => {
  const { w, cancelTask } = setup();
  w.add(vehicleRecord({ id: 'A', status: 'RUNNING' }), taskRecord({ id: 'X', status: 'ASSIGNED', assignedVehicleId: 'A' }));
  const r = await cancelTask({ taskId: 'X', actorName: 'オペ' });
  expect(r).toMatchObject({ kind: 'done', decision: 'abort', commandedVehicleId: 'A', connected: true });
  expect(w.locks).toEqual(['vehicle:A', 'task:X']);
  expect(w.vehicles.get('A')!.status).toBe('IDLE');
  expect(w.commands).toEqual([{ vehicleId: 'A', command: 'CANCEL_TASK', taskId: 'X' }]);
  expect(w.logs.map((l) => l.event.kind)).toEqual(['TASK_ABORTED']);
  if (r.kind === 'done') expect(eventTypes(r.events)).toEqual(['VehicleStatusChanged', 'TasksChanged', 'VehicleFreed']);
});

test('車両が異常停止中なら、中止しても車両の状態は変えず、空いたとも知らせない', async () => {
  const { w, cancelTask } = setup();
  w.add(vehicleRecord({ id: 'A', status: 'ERROR' }), taskRecord({ id: 'X', status: 'IN_PROGRESS', assignedVehicleId: 'A' }));
  const r = await cancelTask({ taskId: 'X', actorName: 'オペ' });
  expect(w.vehicles.get('A')!.status).toBe('ERROR');
  if (r.kind === 'done') expect(eventTypes(r.events)).toEqual(['TasksChanged']);
});

test('通信網につながっていなければ、命令がまだ届いていないことを返す', async () => {
  const { w, cancelTask } = setup();
  w.connected = false;
  w.add(vehicleRecord({ id: 'A', status: 'RUNNING' }), taskRecord({ id: 'X', status: 'ASSIGNED', assignedVehicleId: 'A' }));
  expect(await cancelTask({ taskId: 'X', actorName: 'オペ' })).toMatchObject({ kind: 'done', connected: false });
});

test('終わったタスクは断り、何も書かない', async () => {
  const { w, cancelTask } = setup();
  w.add(taskRecord({ id: 'X', status: 'COMPLETED' }));
  expect(await cancelTask({ taskId: 'X', actorName: 'オペ' })).toEqual({ kind: 'rejected', code: 'TASK_ALREADY_FINISHED' });
  expect(w.histories).toEqual([]);
});

test('無いタスクは not_found', async () => {
  const { cancelTask } = setup();
  expect(await cancelTask({ taskId: 'none', actorName: 'オペ' })).toEqual({ kind: 'not_found' });
});

test('ロックする前に別の車両へ割り当てられていたら、その車両をロックし直してから中止する', async () => {
  const { w, cancelTask } = setup();
  w.add(vehicleRecord({ id: 'A' }), taskRecord({ id: 'X' }));
  // 担当を読んだあと・ロックする前に、自動割り当てが X を A に割り当てる
  w.beforeTx = () => {
    w.tasks.set('X', { ...w.tasks.get('X')!, status: 'ASSIGNED', assignedVehicleId: 'A' });
    w.vehicles.set('A', { ...w.vehicles.get('A')!, status: 'RUNNING' });
  };
  const r = await cancelTask({ taskId: 'X', actorName: 'オペ' });
  expect(r).toMatchObject({ kind: 'done', decision: 'abort', commandedVehicleId: 'A' });
  // 1回目はタスクだけ（何も書かずにやり直す）、2回目は 車両 → タスク
  expect(w.locks).toEqual(['task:X', 'vehicle:A', 'task:X']);
  expect(w.histories.map((h) => h.event.kind)).toEqual(['ABORTED']);
});

test('担当の車両が変わり続けたら、5回で諦めて例外にする（入口が 500 を返す）。何も書かない', async () => {
  const { w, cancelTask } = setup();
  w.add(vehicleRecord({ id: 'A' }), vehicleRecord({ id: 'B' }), taskRecord({ id: 'X', status: 'ASSIGNED', assignedVehicleId: 'A' }));
  // 担当を読んだあと・ロックする前に、毎回ちがう車両の担当に変わる
  w.everyTx = () => {
    const t = w.tasks.get('X')!;
    w.tasks.set('X', { ...t, assignedVehicleId: t.assignedVehicleId === 'A' ? 'B' : 'A' });
  };
  await expect(cancelTask({ taskId: 'X', actorName: 'オペ' })).rejects.toThrow('変わり続けた');
  expect(w.locks.filter((l) => l.startsWith('vehicle:'))).toHaveLength(5);
  expect(w.histories).toEqual([]);
  expect(w.commands).toEqual([]);
});

test('中止したあと車両の記録に失敗しても、イベントは返す（失敗は開発者向けの記録に残す）', async () => {
  const { w, cancelTask: cancel } = setup();
  w.vehicleLog.record = async () => Promise.reject(new Error('記録の失敗'));
  w.add(vehicleRecord({ id: 'A', status: 'RUNNING' }), taskRecord({ id: 'X', status: 'ASSIGNED', assignedVehicleId: 'A' }));
  const r = await cancel({ taskId: 'X', actorName: 'オペ' });
  if (r.kind !== 'done') throw new Error(r.kind);
  expect(eventTypes(r.events)).toEqual(['VehicleStatusChanged', 'TasksChanged', 'VehicleFreed']);
  expect(w.errors).toHaveLength(1);
});
