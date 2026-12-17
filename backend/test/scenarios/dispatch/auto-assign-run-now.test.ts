// spec/dispatch/task-list.feature の「管理者・オペレーターは、見回りを待たずに自動割り当てを1回動かせる」のシナリオのテスト。
// 外の窓口（HTTP の API・MQTT・DB）だけを通す（docs/architecture.md の 16.1）。
// 「自動割り当てを今すぐ1回動かす」は POST /api/dispatch/auto/run（src/dispatch/inbound/autoDispatchHandlers.ts）。
// タスクは DB に置く（API で作ると、作ったその場で自動割り当てが走るため）
import { expect, test } from 'vitest';
import { TaskStatus } from '@prisma/client';
import { givenSetting, givenTask, givenVehicle, setupScenario, testDb } from '../../support';
import type { AutoRunBody } from './races';

const world = setupScenario();

// Background
const MAP_ID = 'demo_map';
const DOCK_A = 'Dock-A';
const DOCK_B = 'Dock-B';

const ERROR_FORBIDDEN = 'この操作を行う権限がありません';

/** Background：地図 demo_map */
async function background() {
  await givenSetting('map.active', MAP_ID);
}

const statusOf = async (taskId: string) => (await testDb().task.findUniqueOrThrow({ where: { id: taskId } })).status;

test('DISPATCH-155 運行管理システムは、自動割り当てを今すぐ動かす頼みを受けると、割り当てたうえで、割り当てた件数を返す', async () => {
  await background();
  // 設定「自動割り当て」が ON で、運行管理システムが車両との通信網につながっている（setupScenario がつないでいる）
  await givenSetting('dispatch.auto_enabled', 'ON');
  const operator = await world.api.loginAs('OPERATOR');
  // 出発地 Dock-A・目的地 Dock-B の、自動割り当ての対象のタスクが2つ割り当て待ちである
  await givenTask({ id: 'X155', startLocation: DOCK_A, targetLocation: DOCK_B, autoAssign: true });
  await givenTask({ id: 'Y155', startLocation: DOCK_A, targetLocation: DOCK_B, autoAssign: true });
  // 空いている車両が2台ある
  await givenVehicle({ id: 'A155' });
  await givenVehicle({ id: 'B155' });

  // When 自動割り当てを今すぐ1回動かす
  const run = await operator.post<AutoRunBody>('/dispatch/auto/run');

  // 割り当てた件数 2 と、設定「自動割り当て」が ON であることが返る
  expect(run.status).toBe(200);
  expect(run.body).toMatchObject({ assigned: 2, enabled: true });
  // 2つのタスクが、それぞれ別の車両に割り当てられる（車両に割り当ての命令が届き、DB でも割り当て済みになる）
  const tasks = await testDb().task.findMany({ where: { id: { in: ['X155', 'Y155'] } } });
  expect(tasks.map((t) => t.status)).toEqual([TaskStatus.ASSIGNED, TaskStatus.ASSIGNED]);
  expect(new Set(tasks.map((t) => t.assignedVehicleId))).toEqual(new Set(['A155', 'B155']));
  for (const t of tasks) {
    await world.vehicles.waitForCommand(t.assignedVehicleId!, (c) => c.type === 'TASK_ASSIGN' && c.taskId === t.id);
  }
});

test('DISPATCH-187 運行管理システムは、設定「自動割り当て」が OFF のときに自動割り当てを今すぐ動かす頼みを受けても、何も割り当てず、件数 0 を返す', async () => {
  await background();
  // 設定「自動割り当て」が OFF である
  await givenSetting('dispatch.auto_enabled', 'OFF');
  const operator = await world.api.loginAs('OPERATOR');
  // 自動割り当ての対象のタスクが1つ割り当て待ちで、空いている車両が1台ある
  await givenTask({ id: 'X187', startLocation: DOCK_A, targetLocation: DOCK_B, autoAssign: true });
  await givenVehicle({ id: 'A187' });

  // When 自動割り当てを今すぐ1回動かす
  const run = await operator.post<AutoRunBody>('/dispatch/auto/run');

  // 割り当てた件数 0 と、設定「自動割り当て」が OFF であることが返る
  expect(run.status).toBe(200);
  expect(run.body).toMatchObject({ assigned: 0, enabled: false });
  // タスクは割り当て待ちのままで、車両には何も送らない
  expect(await statusOf('X187')).toBe(TaskStatus.PENDING);
  await world.flushCommands(operator);
  expect(world.vehicles.commandsFor('A187')).toEqual([]);
});

test('DISPATCH-156 閲覧者が自動割り当てを今すぐ動かそうとしたら、「この操作を行う権限がありません」と断り、何も割り当てない', async () => {
  await background();
  // 設定「自動割り当て」が ON である
  await givenSetting('dispatch.auto_enabled', 'ON');
  // 割り当てられる組み合わせ（割り当て待ちのタスクと空いている車両）を置き、断ったときに割り当てていないことを見る
  await givenTask({ id: 'X156', startLocation: DOCK_A, targetLocation: DOCK_B, autoAssign: true });
  await givenVehicle({ id: 'A156' });
  // 閲覧者がログインしている
  const viewer = await world.api.loginAs('VIEWER');

  // When 閲覧者が自動割り当てを今すぐ1回動かす
  const run = await viewer.post<{ error: string }>('/dispatch/auto/run');

  // 「この操作を行う権限がありません」と断られる
  expect(run.status).toBe(403);
  expect(run.body.error).toBe(ERROR_FORBIDDEN);
  // 何も割り当てない（車両へ送った命令が全部届くのを待ってから見る）
  const operator = await world.api.loginAs('OPERATOR');
  await world.flushCommands(operator);
  expect(world.vehicles.commandsFor('A156')).toEqual([]);
  expect(await statusOf('X156')).toBe(TaskStatus.PENDING);
});
