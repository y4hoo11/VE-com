// spec/dispatch/cancel-task.feature のシナリオのテスト。外の窓口（HTTP の API・MQTT・DB）だけを通す
import { expect, test } from 'vitest';
import { LogLevel, TaskStatus, VehicleStatus } from '@prisma/client';
import { givenSetting, givenTask, givenVehicle, setupScenario, testDb } from '../../support';

const world = setupScenario();

test.each([
  ['割り当て済み', TaskStatus.ASSIGNED],
  ['実行中', TaskStatus.IN_PROGRESS],
])('DISPATCH-031 %s のタスクを取り消すと、車両に中止の命令を送り、車両を待機中に戻す', async (_label, status) => {
  // Given タスクXが <状態> で、車両A（作業中）に割り当てられている。車両Aはほかのタスクを持っていない
  await givenVehicle({ id: 'A', name: '車両A', status: VehicleStatus.RUNNING });
  await givenTask({ id: 'X', title: 'タスクX', status, assignedVehicleId: 'A', ...(status === TaskStatus.IN_PROGRESS ? { startedAt: new Date() } : {}) });
  // 「見回りを待たずに自動割り当てが走る」を確かめるため、自動割り当てを ON にし、割り当て待ちのタスクYを置いておく。
  // 定期の見回りはテストの中では走らない（setupEnv.ts で1時間にしている）ので、Y が割り当てられたら取り消しが頼んだ割り当て
  await givenSetting('dispatch.auto_enabled', 'ON');
  await givenTask({ id: 'Y', title: 'タスクY', startLocation: 'Dock-A', targetLocation: 'Home' });
  const operator = await world.api.loginAs('OPERATOR');

  // When オペレーターがタスクXを取り消す
  const before = new Date();
  const res = await operator.delete('/tasks/X');
  const after = new Date();

  // 応答は「タスクを中止しました」
  expect(res.status).toBe(200);
  expect(res.body).toEqual({ message: 'タスクを中止しました' });

  // 車両Aに中止の命令（タスクXの ID）が、ブローカー経由で届く
  const command = await world.vehicles.waitForCommand('A', (c) => c.action === 'CANCEL_TASK');
  expect(command).toEqual({ action: 'CANCEL_TASK', taskId: 'X' });

  // タスクXの状態は取り消し済みになり、終了日時に今の時刻が入る
  const task = await testDb().task.findUniqueOrThrow({ where: { id: 'X' } });
  expect(task.status).toBe(TaskStatus.CANCELLED);
  expect(task.completedAt!.getTime()).toBeGreaterThanOrEqual(before.getTime());
  expect(task.completedAt!.getTime()).toBeLessThanOrEqual(after.getTime());

  // 車両Aの状態は待機中になり、見回りを待たずに自動割り当てが走る：
  // 空いた車両Aに、割り当て待ちのタスクYの割り当ての命令が届く（自動割り当ては待機中の車両しか選ばないので、
  // これで車両Aが待機中に戻ったことも分かる。DB の状態は、Y の割り当てで作業中に変わるので直接は見ない）
  const assign = await world.vehicles.waitForCommand('A', (c) => c.type === 'TASK_ASSIGN' && c.taskId === 'Y');
  expect(assign).toMatchObject({ type: 'TASK_ASSIGN', taskId: 'Y' });

  // 車両Aの記録に、警告として「タスク [タスクX] を中止しました（CANCEL_TASK, 操作: オペレーターの名前）」が残る
  const logs = await testDb().vehicleLog.findMany({ where: { vehicleId: 'A' } });
  expect(logs.map((l) => ({ level: l.logLevel, message: l.message }))).toContainEqual({
    level: LogLevel.WARN,
    message: `タスク [タスクX] を中止しました（CANCEL_TASK, 操作: ${operator.user!.username}）`,
  });
});
