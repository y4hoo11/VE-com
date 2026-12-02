// spec/dispatch/auto-assign-stop.feature のシナリオのテスト。外の窓口（HTTP の API・MQTT・DB）だけを通す（docs/architecture.md の 16.1）
import { expect, test } from 'vitest';
import { TaskStatus } from '@prisma/client';
import { givenSetting, givenTask, givenVehicle, setupScenario, testDb, type ApiClient } from '../../support';
import type { AutoRunBody } from './races';

const world = setupScenario();

// Background
const BATT_MIN_PCT = 20;
const BATT_WARN_PCT = 30;
const MAP_ID = 'demo_map';
const DOCK_A = 'Dock-A';
const DOCK_B = 'Dock-B';

async function background() {
  await givenSetting('ops.batt_min', String(BATT_MIN_PCT));
  await givenSetting('ops.batt_warn', String(BATT_WARN_PCT));
  await givenSetting('map.active', MAP_ID);
  return world.api.loginAs('OPERATOR');
}

async function noteOf(operator: ApiClient, taskId: string) {
  const res = await operator.get<{ id: string; autoDispatchNote: string | null }[]>('/tasks');
  return res.body.find((t) => t.id === taskId)?.autoDispatchNote;
}

test('DISPATCH-013 設定「自動割り当て」が OFF なら割り当てない', async () => {
  const operator = await background();
  await givenSetting('dispatch.auto_enabled', 'OFF');
  await givenVehicle({ id: 'A013' });

  // When 出発地 Dock-A のタスクができる
  const created = await operator.post<{ id: string }>('/tasks', { title: 'タスクX', startLocation: DOCK_A, targetLocation: DOCK_B });
  expect(created.status).toBe(201);
  // 作ったときの割り当てが終わるのを待つ（「今すぐ割り当て」は、走っている分が終わってから1回走る）。OFF なので何も割り当てない
  const run = await operator.post<AutoRunBody>('/dispatch/auto/run');
  expect(run.body).toMatchObject({ enabled: false, assigned: 0, waiting: {} });

  // タスクは割り当て待ちのままで、待ちの理由は出ない
  expect((await testDb().task.findUniqueOrThrow({ where: { id: created.body.id } })).status).toBe(TaskStatus.PENDING);
  expect(await noteOf(operator, created.body.id)).toBeNull();
  await world.flushCommands(operator);
  expect(world.vehicles.commandsFor('A013')).toEqual([]);
});

test('DISPATCH-014 設定「自動割り当て」を一度も保存していなければ、割り当てない', async () => {
  const operator = await background();
  // 設定「自動割り当て」は一度も保存していない（テストごとに DB を空にしている）
  expect(await testDb().systemSetting.findUnique({ where: { key: 'dispatch.auto_enabled' } })).toBeNull();
  await givenVehicle({ id: 'A014' });
  await givenTask({ id: 'X014', startLocation: DOCK_A, targetLocation: DOCK_B });

  // When 自動割り当てが走る
  const run = await operator.post<AutoRunBody>('/dispatch/auto/run');

  // 自動割り当ては OFF として扱われ、何も割り当てない
  expect(run.status).toBe(200);
  expect(run.body).toMatchObject({ enabled: false, assigned: 0 });
  expect((await operator.get<{ enabled: boolean }>('/dispatch/auto')).body.enabled).toBe(false);
  expect((await testDb().task.findUniqueOrThrow({ where: { id: 'X014' } })).status).toBe(TaskStatus.PENDING);
  await world.flushCommands(operator);
  expect(world.vehicles.commandsFor('A014')).toEqual([]);
});
