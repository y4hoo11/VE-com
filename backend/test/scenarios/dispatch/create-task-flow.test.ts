// spec/dispatch/create-task.feature のうち、作るときの権限（DISPATCH-131）と、作ったあとの割り当て（DISPATCH-138・177・178）の、運行管理システムの側のテスト。
// 外の窓口（HTTP の API・MQTT・DB）だけを通す（docs/architecture.md の 16.1）。
// 「tanaka」はオペレーター（support の USER_NAMES の OPERATOR）、「yamada」は閲覧者（VIEWER）で置き換える。
// 「続けて手動の割り当てに進むか」と知らせる文は、画面だけが決める。frontend/src/app/taskCreateFlow.test.tsx で確かめる（DISPATCH-170 も画面だけ）。
// spec の同じ feature のテストは create-task.test.ts にもある（作るときの入力の確かめ）
import { expect, test } from 'vitest';
import { TaskStatus } from '@prisma/client';
import { givenSetting, givenVehicle, setupScenario, testDb, type ApiClient } from '../../support';
import type { AutoRunBody } from './races';

const world = setupScenario();

// Background：使用する地図は demo_map（地点は本物の demo_map のもの。test/support/setupEnv.ts が置く）
const MAP_ID = 'demo_map';
const DOCK_A = 'Dock-A'; // (-3, -0.8)
const DOCK_B = 'Dock-B';

async function background(): Promise<ApiClient> {
  await givenSetting('map.active', MAP_ID);
  return world.api.loginAs('OPERATOR');
}

const createTask = (user: ApiClient, body: Record<string, unknown> = {}) =>
  user.post<Record<string, unknown>>('/tasks', { title: '部品運搬', startLocation: DOCK_A, targetLocation: DOCK_B, ...body });

test('DISPATCH-131 閲覧者がタスクを作ろうとしたら、「この操作を行う権限がありません」と断り、タスクを作らない', async () => {
  await background();
  const yamada = await world.api.loginAs('VIEWER');

  expect(await createTask(yamada)).toEqual({ status: 403, body: { error: 'この操作を行う権限がありません' } });
  expect(await testDb().task.count()).toBe(0);
});

test('DISPATCH-138 設定「自動割り当て」が ON で、自動割り当ての対象として作ると、割り当て待ちで保存し、見回りを待たずに自動割り当てが1回動く', async () => {
  const tanaka = await background();
  await givenSetting('dispatch.auto_enabled', 'ON');
  // 空いている車両が出発地 Dock-A にいる（見回りはテストの中では1時間ごとなので、割り当てられたら作ったきっかけで動いたと分かる）
  await givenVehicle({ id: 'A138', currentX: -3, currentY: -0.8, batteryLevel: 80, currentMapId: MAP_ID });

  const res = await createTask(tanaka, { autoAssign: true });

  // 作った時点では割り当て待ちで保存され、自動割り当ての対象である
  expect(res.status).toBe(201);
  expect(res.body).toMatchObject({ status: TaskStatus.PENDING, autoAssign: true });
  const taskId = String(res.body.id);
  // 「今すぐ割り当て」も見回りも待たずに、作ったきっかけで自動割り当てが動き、車両に割り当ての命令が1つ届く
  await world.vehicles.waitForCommand('A138', (c) => c.type === 'TASK_ASSIGN' && c.taskId === taskId);
  await world.flushCommands(tanaka);
  expect(world.vehicles.commandsFor('A138').filter((c) => c.type === 'TASK_ASSIGN')).toHaveLength(1);
  const saved = await testDb().task.findUniqueOrThrow({ where: { id: taskId } });
  expect({ status: saved.status, assignedVehicleId: saved.assignedVehicleId }).toEqual({ status: TaskStatus.ASSIGNED, assignedVehicleId: 'A138' });
});

test('DISPATCH-177 設定「自動割り当て」が OFF なら、作ったタスクを割り当て待ちで保存し、自動では割り当てない', async () => {
  const tanaka = await background();
  await givenSetting('dispatch.auto_enabled', 'OFF');
  await givenVehicle({ id: 'A177', currentX: -3, currentY: -0.8, batteryLevel: 80, currentMapId: MAP_ID });

  const res = await createTask(tanaka);

  expect(res.status).toBe(201);
  const taskId = String(res.body.id);
  // 作ったきっかけの自動割り当てが終わるのを待つ（「今すぐ割り当て」は走っている途中の分を待つ。OFF なので何もしない）
  const run = await tanaka.post<AutoRunBody>('/dispatch/auto/run');
  expect(run.body).toMatchObject({ enabled: false, assigned: 0 });
  await world.flushCommands(tanaka);
  const saved = await testDb().task.findUniqueOrThrow({ where: { id: taskId } });
  expect({ status: saved.status, assignedVehicleId: saved.assignedVehicleId }).toEqual({ status: TaskStatus.PENDING, assignedVehicleId: null });
  expect(world.vehicles.commandsFor('A177')).toEqual([]);
});

test('DISPATCH-178 設定「自動割り当て」が ON で、自動割り当ての対象外として作ると、割り当てずに割り当て待ちのまま残す', async () => {
  const tanaka = await background();
  await givenSetting('dispatch.auto_enabled', 'ON');
  await givenVehicle({ id: 'A178', currentX: -3, currentY: -0.8, batteryLevel: 80, currentMapId: MAP_ID });

  const res = await createTask(tanaka, { autoAssign: false });

  expect(res.status).toBe(201);
  const taskId = String(res.body.id);
  // 作ったきっかけの自動割り当てが終わるのを待つ（「今すぐ割り当て」は走っている途中の分を待つ）。もう1回走らせても割り当てない
  const run = await tanaka.post<AutoRunBody>('/dispatch/auto/run');
  expect(run.body).toMatchObject({ enabled: true, assigned: 0 });
  // backend が送った命令が全部届いてから見る
  await world.flushCommands(tanaka);
  // タスクは割り当て待ちで保存され、自動割り当ての対象外で、担当車両はいない
  const saved = await testDb().task.findUniqueOrThrow({ where: { id: taskId } });
  expect({ status: saved.status, autoAssign: saved.autoAssign, assignedVehicleId: saved.assignedVehicleId }).toEqual({
    status: TaskStatus.PENDING,
    autoAssign: false,
    assignedVehicleId: null,
  });
  expect(world.vehicles.commandsFor('A178')).toEqual([]);
});
