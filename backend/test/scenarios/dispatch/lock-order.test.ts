// ロックの順番（車両 → タスク。docs/architecture.md の 11.1）を、外から確かめるテスト。仕様のシナリオには無い不変の性質なので、ID は付けない。
// 取り消しと状態の手動の変更が、どちらも 車両 → タスク の順にロックすることを、DB の行のロックで backend を止めて確かめる（16.1）。
// 前は手動の変更が タスク → 車両 の順だったので、取り消し（車両 → タスク）と同時に起きるとデッドロックしえた
import { expect, test } from 'vitest';
import { TaskStatus, VehicleStatus } from '@prisma/client';
import { givenTask, givenVehicle, lockRow, setupScenario, testDb, waitForLockWaiters } from '../../support';
import { SQL } from './races';

const world = setupScenario();

// テストが車両Aの行をロックし、先に取り消し、次に手動の変更（完了へ）を始める。どちらも最初に車両Aの行をロックしようとして待つ
// （手動の変更がタスクの行を先にロックしていたら、ここで2つ目の待ちにならない）。
// ロックを放すと、先に待っていた取り消しが車両 → タスクの順に進んで終わり、そのあと手動の変更が、取り消し済みのタスクを見て断る
test('（不変）取り消しと手動の状態変更が同時に起きても、デッドロックしない', async () => {
  const operator = await world.api.loginAs('OPERATOR');
  const vehicleId = 'A-LOCK';
  const taskId = 'X-LOCK';
  await givenVehicle({ id: vehicleId, status: VehicleStatus.RUNNING });
  await givenTask({ id: taskId, title: 'タスクX', status: TaskStatus.IN_PROGRESS, assignedVehicleId: vehicleId, startedAt: new Date() });

  const lock = await lockRow('vehicles', vehicleId);
  const cancelling = operator.delete(`/tasks/${taskId}`);
  await waitForLockWaiters(SQL.lockVehicle, 1);
  const completing = operator.patch(`/tasks/${taskId}`, { status: TaskStatus.COMPLETED });
  await waitForLockWaiters(SQL.lockVehicle, 2);
  await lock.commit();
  const [cancel, complete] = await Promise.all([cancelling, completing]);

  // どちらも 500（デッドロック）にならない。取り消しが通り、手動の変更は取り消し済みからは変えられないと断られる
  expect(cancel.status).toBe(200);
  expect(complete.status).toBe(409);
  expect(complete.body).toMatchObject({ code: 'BAD_TRANSITION', from: TaskStatus.CANCELLED, to: TaskStatus.COMPLETED });
  const task = await testDb().task.findUniqueOrThrow({ where: { id: taskId } });
  expect(task.status).toBe(TaskStatus.CANCELLED);
  expect((await testDb().vehicle.findUniqueOrThrow({ where: { id: vehicleId } })).status).toBe(VehicleStatus.IDLE);
});
