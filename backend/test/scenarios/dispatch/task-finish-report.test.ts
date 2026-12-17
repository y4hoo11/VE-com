// spec/dispatch/task-lifecycle.feature の「タスクの状態を、担当車両から届いた進捗（agv/{id}/task）に合わせる」のうち、
// 車両から完了・失敗・中止の知らせが届いたときのシナリオのテスト（実行中の知らせなどは task-progress.test.ts）。
// 外の窓口（HTTP の API・MQTT・画面の Socket.IO・DB）だけを通す（docs/architecture.md の 16.1）
import { expect, test } from 'vitest';
import { LogLevel, TaskStatus, VehicleStatus } from '@prisma/client';
import { eventually, givenSetting, givenTask, givenVehicle, setupScenario, testDb } from '../../support';

const world = setupScenario();

const STATES = [
  { label: '割り当て済み', status: TaskStatus.ASSIGNED },
  { label: '実行中', status: TaskStatus.IN_PROGRESS },
];

const logsOf = async (vehicleId: string) =>
  (await testDb().vehicleLog.findMany({ where: { vehicleId }, orderBy: { id: 'asc' } })).map((l) => ({ level: l.logLevel, message: l.message }));

/** Given タスクXが <状態> で、車両A（作業中）に割り当てられている */
async function givenTaskOf(vehicleId: string, taskId: string, status: TaskStatus) {
  await givenVehicle({ id: vehicleId, status: VehicleStatus.RUNNING });
  await givenTask({ id: taskId, title: 'タスクX', status, assignedVehicleId: vehicleId, ...(status === TaskStatus.IN_PROGRESS ? { startedAt: new Date() } : {}) });
}

/** 車両から知らせを送り、タスクが to になるまで待つ。終了日時が、送る前から終わるまでの間に入ったことも確かめる */
async function reportAndExpectFinished(vehicleId: string, taskId: string, to: TaskStatus, message = '') {
  const before = new Date();
  await world.vehicles.taskProgress(vehicleId, { taskId, status: to, phase: null, progress: 100, message });
  const task = await eventually(async () => {
    const t = await testDb().task.findUniqueOrThrow({ where: { id: taskId } });
    expect(t.status).toBe(to);
    return t;
  });
  const after = new Date();
  expect(task.completedAt!.getTime()).toBeGreaterThanOrEqual(before.getTime());
  expect(task.completedAt!.getTime()).toBeLessThanOrEqual(after.getTime());
}

test.each(STATES)('DISPATCH-071 $label のタスクに車両から完了の知らせが届いたら、タスクを完了にする', async ({ status }) => {
  const vehicleId = `A071-${status}`;
  const taskX = `X071-${status}`;
  const taskY = `Y071-${status}`;
  const vehicleB = `B071-${status}`;
  // Given タスクXが <状態> で、車両Aに割り当てられている
  await givenTaskOf(vehicleId, taskX, status);
  // 「見回りを待たずに自動割り当てが走る」を確かめるため、自動割り当てを ON にし、割り当て待ちのタスクYと、待機中の車両Bを置いておく。
  // DB に直接入れたので、ここではまだ自動割り当ては走らない。定期の見回りもテストの中では走らない（setupEnv.ts で1時間にしている）ので、
  // Y が割り当てられたら、完了の知らせが頼んだ割り当て
  await givenSetting('dispatch.auto_enabled', 'ON');
  await givenVehicle({ id: vehicleB });
  await givenTask({ id: taskY, title: 'タスクY', startLocation: 'Dock-A', targetLocation: 'Home' });

  // When 車両Aから、タスクXを完了したという知らせが届く
  // Then タスクXの状態は完了になり、終了日時に今の時刻が入る
  await reportAndExpectFinished(vehicleId, taskX, TaskStatus.COMPLETED);

  // And 見回りを待たずに自動割り当てが走る：待機中の車両Bに、タスクYの割り当ての命令が届く
  expect(await world.vehicles.waitForCommand(vehicleB, (c) => c.type === 'TASK_ASSIGN' && c.taskId === taskY)).toMatchObject({ type: 'TASK_ASSIGN', taskId: taskY });
  // And 車両Aの記録に「タスク「タスクX」: 完了しました」が残る
  await eventually(async () => expect(await logsOf(vehicleId)).toContainEqual({ level: LogLevel.INFO, message: 'タスク「タスクX」: 完了しました' }));
  // And 車両Aの状態は、タスクの側では変えない（車両の定期報告で変わる）
  expect((await testDb().vehicle.findUniqueOrThrow({ where: { id: vehicleId } })).status).toBe(VehicleStatus.RUNNING);
});

test.each(STATES)('DISPATCH-072 $label のタスクに車両から失敗の知らせが届いたら、タスクを失敗にする', async ({ status }) => {
  const vehicleId = `A072-${status}`;
  const taskX = `X072-${status}`;
  // Given タスクXが <状態> で、車両Aに割り当てられている
  await givenTaskOf(vehicleId, taskX, status);

  // When 車両Aから、タスクXに失敗したという知らせ（理由「経路が見つかりません」）が届く
  // Then タスクXの状態は失敗になり、終了日時に今の時刻が入る
  await reportAndExpectFinished(vehicleId, taskX, TaskStatus.FAILED, '経路が見つかりません');

  // And 車両Aの記録に、異常として「タスク「タスクX」: 失敗しました（経路が見つかりません）」が残る
  await eventually(async () => expect(await logsOf(vehicleId)).toContainEqual({ level: LogLevel.ERROR, message: 'タスク「タスクX」: 失敗しました（経路が見つかりません）' }));
});

test.each(STATES)('DISPATCH-073 $label のタスクに車両から中止の知らせが届いたら、タスクを取り消し済みにする', async ({ status }) => {
  const vehicleId = `A073-${status}`;
  const taskX = `X073-${status}`;
  // Given タスクXが <状態> で、車両Aに割り当てられている
  await givenTaskOf(vehicleId, taskX, status);

  // When 車両Aから、タスクXを中止したという知らせが届く
  // Then タスクXの状態は取り消し済みになり、終了日時に今の時刻が入る
  await reportAndExpectFinished(vehicleId, taskX, TaskStatus.CANCELLED);

  // And 車両Aの記録に「タスク「タスクX」: 中止されました」が残る
  await eventually(async () => expect(await logsOf(vehicleId)).toContainEqual({ level: LogLevel.INFO, message: 'タスク「タスクX」: 中止されました' }));
});
