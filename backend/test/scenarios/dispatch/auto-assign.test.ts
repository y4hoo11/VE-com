// spec/dispatch/auto-assign.feature のシナリオのテスト。外の窓口（HTTP の API・MQTT・画面の Socket.IO・DB）だけを通す（docs/architecture.md の 16.1）。
// 自動割り当ては、API でタスクを作るとその場で走る（定期の見回りはテストの中では1時間にしてある）。
// 「自動割り当てが走る」は、オペレーターの「今すぐ割り当て」（POST /api/dispatch/auto/run）で起こす。
// 割り当ての決め方そのものの境目（ちょうど 3000 ミリ秒・予定日時ちょうど）は、時計を止められる単体テスト（packages/domain/src/dispatch/assignment.scenarios.test.ts）でも確かめている
//
// 書いていないもの：
//   - DISPATCH-020（3秒ごとの見回り）… 時間が過ぎることが条件。見回りのタイマーを偽物にした単体テスト src/dispatch/inbound/autoDispatchScheduler.test.ts で確かめる（16.1 の「時計」）
import { expect, test } from 'vitest';
import { LogLevel, TaskStatus, VehicleStatus } from '@prisma/client';
import { eventually, givenSetting, givenTask, givenVehicle, setupScenario, testDb, TEST_PASSWORD, type ApiClient } from '../../support';
import { NOTE_REDECIDING, startAssignHeldAtVehicle, startAutoRunHeldAtVehicle, type AutoRunBody } from './races';

const world = setupScenario();

// Background
const BATT_MIN_PCT = 20; // 割り当てない電池残量
const BATT_WARN_PCT = 30; // バッテリー警告
const MAP_ID = 'demo_map';
// 地点は本物の demo_map のもの（edge_ai/ros2_ws/src/agv_navigation/config/waypoints.yaml。test/support/setupEnv.ts が demo_map のためのファイルとして置く）
const DOCK_A = 'Dock-A'; // (-3, -0.8)
const DOCK_B = 'Dock-B'; // (0, -4)
const DOCK_A_XY = { x: -3, y: -0.8 };
const STATION_1_XY = { x: 2.25, y: 1 };

const NOTE_NO_VEHICLE = '空いている車両がありません';
const NOTE_SCHEDULED = '予定日時になったら割り当てます';
const NOTE_FAILED = '割り当てに失敗しました（サーバーのログを確認してください）';
const ONE_HOUR_MS = 60 * 60 * 1000;

/** Background：自動割り当て ON、割り当てない電池残量 20%・バッテリー警告 30%、地図 demo_map（地点は本物の demo_map のもの）。ブローカーには setupScenario がつないでいる */
async function background() {
  await givenSetting('dispatch.auto_enabled', 'ON');
  await givenSetting('ops.batt_min', String(BATT_MIN_PCT));
  await givenSetting('ops.batt_warn', String(BATT_WARN_PCT));
  await givenSetting('map.active', MAP_ID);
  return world.api.loginAs('OPERATOR');
}

/** タスクを作る（画面の「タスクを作る」と同じ API）。作ると見回りを待たずに自動割り当てが走る */
async function createTask(operator: ApiClient, body: Record<string, unknown>) {
  const res = await operator.post<{ id: string }>('/tasks', { title: 'タスクX', startLocation: DOCK_A, targetLocation: DOCK_B, ...body });
  expect(res.status).toBe(201);
  return res.body.id;
}

/** タスク一覧に出る、割り当て待ちの理由 */
async function noteOf(operator: ApiClient, taskId: string) {
  const res = await operator.get<{ id: string; autoDispatchNote: string | null }[]>('/tasks');
  return res.body.find((t) => t.id === taskId)?.autoDispatchNote;
}

/** タスクが割り当て待ちのまま、その理由で待つことを確かめる */
async function expectWaiting(operator: ApiClient, taskId: string, note: string) {
  await eventually(async () => expect(await noteOf(operator, taskId)).toBe(note));
  expect((await testDb().task.findUniqueOrThrow({ where: { id: taskId } })).status).toBe(TaskStatus.PENDING);
}

/** タスクがその車両に割り当てられたことを、車両に届いた命令と DB で確かめる */
async function expectAssigned(taskId: string, vehicleId: string) {
  await world.vehicles.waitForCommand(vehicleId, (c) => c.type === 'TASK_ASSIGN' && c.taskId === taskId);
  const task = await testDb().task.findUniqueOrThrow({ where: { id: taskId } });
  expect(task.status).toBe(TaskStatus.ASSIGNED);
  expect(task.assignedVehicleId).toBe(vehicleId);
}

test('DISPATCH-001 一番近い車両を選ぶ', async () => {
  const operator = await background();
  const batteryPct = 80;
  const distanceAM = 10;
  const distanceBM = 5;
  await givenVehicle({ id: 'A001', currentX: DOCK_A_XY.x + distanceAM, currentY: DOCK_A_XY.y, batteryLevel: batteryPct, currentMapId: MAP_ID });
  await givenVehicle({ id: 'B001', currentX: DOCK_A_XY.x + distanceBM, currentY: DOCK_A_XY.y, batteryLevel: batteryPct, currentMapId: MAP_ID });

  const taskId = await createTask(operator, { title: 'タスクX', startLocation: DOCK_A, targetLocation: DOCK_B, autoAssign: true });

  // 車両Bに割り当ての命令（タスクの ID・タイトル・出発地・目的地）が送られる
  const command = await world.vehicles.waitForCommand('B001', (c) => c.type === 'TASK_ASSIGN');
  expect(command).toEqual({ type: 'TASK_ASSIGN', taskId, taskTitle: 'タスクX', startLocation: DOCK_A, targetLocation: DOCK_B });
  // タスクは車両Bに割り当てられ、状態は割り当て済みになる。車両Bの状態は作業中になる
  await expectAssigned(taskId, 'B001');
  expect((await testDb().vehicle.findUniqueOrThrow({ where: { id: 'B001' } })).status).toBe(VehicleStatus.RUNNING);
  expect((await testDb().vehicle.findUniqueOrThrow({ where: { id: 'A001' } })).status).toBe(VehicleStatus.IDLE);
  // タスクの履歴に、出発地までの距離と電池を添えて残る
  const notes = (await testDb().taskHistory.findMany({ where: { taskId } })).map((h) => h.note);
  expect(notes).toContain(`自動割り当て: 車両 [B001] にタスクが配車されました（${DOCK_A} まで約 ${distanceBM.toFixed(1)} m、電池 ${batteryPct}%）`);
});

test('DISPATCH-062 遠い車両は、電池が多くても選ばない', async () => {
  const operator = await background();
  // Station-1 は (2.25, 1)。車両A (2.25, 4) まで 3m、車両B (2.25, -5) まで 6m
  await givenVehicle({ id: 'A062', currentX: STATION_1_XY.x, currentY: STATION_1_XY.y + 3, batteryLevel: 40 });
  await givenVehicle({ id: 'B062', currentX: STATION_1_XY.x, currentY: STATION_1_XY.y - 6, batteryLevel: 90 });
  const taskId = await createTask(operator, { startLocation: 'Station-1' });
  await expectAssigned(taskId, 'A062');
});

test('DISPATCH-002 距離が同じなら電池の多い車両を選ぶ', async () => {
  const operator = await background();
  await givenVehicle({ id: 'A002', currentX: DOCK_A_XY.x, currentY: DOCK_A_XY.y + 5, batteryLevel: 60 });
  await givenVehicle({ id: 'B002', currentX: DOCK_A_XY.x, currentY: DOCK_A_XY.y - 5, batteryLevel: 90 });
  const taskId = await createTask(operator, {});
  await expectAssigned(taskId, 'B002');
});

test('DISPATCH-003 距離も電池も同じなら、車両の一覧で先に来た方に割り当てる', async () => {
  const operator = await background();
  // 車両の一覧（運行管理システムが DB から読み出した順）で、先に登録した車両Aが先に来る
  await givenVehicle({ id: 'A003', currentX: DOCK_A_XY.x, currentY: DOCK_A_XY.y + 5, batteryLevel: 80 });
  await givenVehicle({ id: 'B003', currentX: DOCK_A_XY.x, currentY: DOCK_A_XY.y - 5, batteryLevel: 80 });
  const taskId = await createTask(operator, {});
  await expectAssigned(taskId, 'A003');
});

test('DISPATCH-004 空いている車両がないときは待つ', async () => {
  const operator = await background();
  await givenVehicle({ id: 'A004', status: VehicleStatus.ERROR });
  const taskId = await createTask(operator, {});
  await expectWaiting(operator, taskId, NOTE_NO_VEHICLE);
});

/** 割り当て待ちのタスクを2つ置いて、「今すぐ割り当て」を押す */
async function runWithTwoTasks(operator: ApiClient, x: Parameters<typeof givenTask>[0], y: Parameters<typeof givenTask>[0]) {
  await givenTask({ startLocation: DOCK_A, targetLocation: DOCK_B, ...x });
  await givenTask({ startLocation: DOCK_A, targetLocation: DOCK_B, ...y });
  const res = await operator.post<AutoRunBody>('/dispatch/auto/run');
  expect(res.status).toBe(200);
  return res.body;
}

test('DISPATCH-005 優先度の高いタスクから割り当てる', async () => {
  const operator = await background();
  await givenVehicle({ id: 'A005' });
  const body = await runWithTwoTasks(operator, { id: 'X005', priority: 1 }, { id: 'Y005', priority: 3 });
  expect(body.assigned).toBe(1);
  await expectAssigned('Y005', 'A005');
  await expectWaiting(operator, 'X005', NOTE_NO_VEHICLE);
});

test('DISPATCH-006 優先度が同じなら、予定日時の無いタスクより、予定日時のあるタスクを先に割り当てる', async () => {
  const operator = await background();
  await givenVehicle({ id: 'A006' });
  const pastSchedule = new Date(Date.now() - ONE_HOUR_MS);
  await runWithTwoTasks(operator, { id: 'X006', priority: 3, scheduledAt: null }, { id: 'Y006', priority: 3, scheduledAt: pastSchedule });
  await expectAssigned('Y006', 'A006');
  expect((await testDb().task.findUniqueOrThrow({ where: { id: 'X006' } })).status).toBe(TaskStatus.PENDING);
});

test('DISPATCH-007 優先度も予定日時も同じなら、先に作ったタスクから割り当てる', async () => {
  const operator = await background();
  await givenVehicle({ id: 'A007' });
  const createdX = new Date('2026-12-01T10:00:00+09:00');
  const createdY = new Date('2026-12-01T09:00:00+09:00');
  await runWithTwoTasks(operator, { id: 'X007', priority: 3, createdAt: createdX }, { id: 'Y007', priority: 3, createdAt: createdY });
  await expectAssigned('Y007', 'A007');
  expect((await testDb().task.findUniqueOrThrow({ where: { id: 'X007' } })).status).toBe(TaskStatus.PENDING);
});

test('DISPATCH-008 1回の見回りでは、1台の車両にタスクを1つだけ割り当てる', async () => {
  const operator = await background();
  await givenVehicle({ id: 'A008' });
  const body = await runWithTwoTasks(operator, { id: 'X008', priority: 3 }, { id: 'Y008', priority: 1 });
  expect(body.assigned).toBe(1);
  await expectAssigned('X008', 'A008');
  await expectWaiting(operator, 'Y008', NOTE_NO_VEHICLE);
  // backend が送った命令が全部届いてから見る
  await world.flushCommands(operator);
  expect(world.vehicles.commandsFor('A008').filter((c) => c.type === 'TASK_ASSIGN')).toHaveLength(1);
});

test('DISPATCH-009 予定日時がまだ来ていないタスクは待つ', async () => {
  const operator = await background();
  await givenVehicle({ id: 'A009' });
  const taskId = await createTask(operator, { scheduledAt: new Date(Date.now() + ONE_HOUR_MS).toISOString() });
  await expectWaiting(operator, taskId, NOTE_SCHEDULED);
});

test('DISPATCH-060 予定日時ちょうどになったら、割り当てる', async () => {
  const operator = await background();
  await givenVehicle({ id: 'A060' });
  // 本物の時計なので、割り当てを決める時点では「今」をわずかに過ぎている（ちょうどの境目は assignment.scenarios.test.ts（packages/domain））
  const taskId = await createTask(operator, { scheduledAt: new Date().toISOString() });
  await expectAssigned(taskId, 'A060');
});

// 今の地図に無い地点のタスクは、API では作れない（DISPATCH-135）。作ったあとで地図を切り替えて地点が無くなったときに起こるので、DB に直接置く
test('DISPATCH-010 出発地が今の地図に無いタスクは待つ', async () => {
  const operator = await background();
  await givenVehicle({ id: 'A010' });
  await givenTask({ id: 'X010', startLocation: 'Station-9', targetLocation: DOCK_B });
  await operator.post('/dispatch/auto/run');
  await expectWaiting(operator, 'X010', `出発地「Station-9」が地図 ${MAP_ID} にありません`);
});

test('DISPATCH-011 目的地が今の地図に無いタスクは待つ', async () => {
  const operator = await background();
  await givenVehicle({ id: 'A011' });
  await givenTask({ id: 'X011', startLocation: DOCK_A, targetLocation: 'Station-9' });
  await operator.post('/dispatch/auto/run');
  await expectWaiting(operator, 'X011', `目的地「Station-9」が地図 ${MAP_ID} にありません`);
});

test('DISPATCH-015 自動割り当ての対象から外したタスクは割り当てない', async () => {
  const operator = await background();
  await givenVehicle({ id: 'A015' });
  const taskId = await createTask(operator, { autoAssign: false });
  // 作ったときの割り当てが終わるのを待ち、もう1回走らせても割り当てない
  const run = await operator.post<AutoRunBody>('/dispatch/auto/run');
  expect(run.body).toMatchObject({ enabled: true, assigned: 0 });
  // タスクは割り当て待ちのままで、待ちの理由は出ない
  expect((await testDb().task.findUniqueOrThrow({ where: { id: taskId } })).status).toBe(TaskStatus.PENDING);
  expect(await noteOf(operator, taskId)).toBeNull();
  // backend が送った命令が全部届いてから見る
  await world.flushCommands(operator);
  expect(world.vehicles.commandsFor('A015')).toEqual([]);
});

test('DISPATCH-017 充電場所で待機していても、電池がバッテリー警告以上なら割り当てる', async () => {
  const operator = await background();
  await givenVehicle({ id: 'A017', status: VehicleStatus.CHARGING, batteryLevel: BATT_WARN_PCT });
  const taskId = await createTask(operator, {});
  await expectAssigned(taskId, 'A017');
});

test('DISPATCH-061 充電場所にいなければ、電池がバッテリー警告未満でも、割り当てない電池残量以上なら割り当てる', async () => {
  const operator = await background();
  const batteryPct = 25;
  expect(batteryPct).toBeLessThan(BATT_WARN_PCT);
  expect(batteryPct).toBeGreaterThanOrEqual(BATT_MIN_PCT);
  await givenVehicle({ id: 'A061', status: VehicleStatus.IDLE, batteryLevel: batteryPct });
  const taskId = await createTask(operator, {});
  await expectAssigned(taskId, 'A061');
});

// 本物の時計なので、割り当てを決める時点では、データを作ってから少し時間が過ぎている。
// 3001 ミリ秒の行は、作った時点で 3001 ミリ秒前なので、決める時点でも必ず 3000 ミリ秒を超えている。
// 3000 ミリ秒の行は、ちょうど 3000 にはできないので、決めるまでにかかる時間（CLOCK_SLACK_MS 以内）を差し引いた分だけ前にする。
// ちょうど 3000 ミリ秒の境目は assignment.scenarios.test.ts（packages/domain）（時計を止めた単体テスト）で確かめている
const CLOCK_SLACK_MS = 1000;
test.each([
  { elapsedMs: 3000, heartbeatAgoMs: 3000 - CLOCK_SLACK_MS, assigned: true },
  { elapsedMs: 3001, heartbeatAgoMs: 3001, assigned: false },
])('DISPATCH-019 最後の定期報告から $elapsedMs ミリ秒前なら、割り当てる=$assigned', async ({ elapsedMs, heartbeatAgoMs, assigned }) => {
  const operator = await background();
  const vehicleId = `A019-${elapsedMs}`;
  await givenVehicle({ id: vehicleId, lastHeartbeat: new Date(Date.now() - heartbeatAgoMs) });
  const taskId = await createTask(operator, {});
  if (assigned) await expectAssigned(taskId, vehicleId);
  else await expectWaiting(operator, taskId, NOTE_NO_VEHICLE);
});

test.each([
  { state: '割り当て済み', status: TaskStatus.ASSIGNED, how: '自動割り当て' },
  { state: '実行中', status: TaskStatus.IN_PROGRESS, how: '自動割り当て' },
  { state: '割り当て済み', status: TaskStatus.ASSIGNED, how: '手動の割り当て' },
  { state: '実行中', status: TaskStatus.IN_PROGRESS, how: '手動の割り当て' },
] as const)('DISPATCH-022 $state のタスクを持つ車両には、$howでも割り当てない', async ({ status, how }) => {
  const operator = await background();
  const suffix = `${status}-${how === '自動割り当て' ? 'auto' : 'manual'}`;
  const vehicleId = `A022-${suffix}`;
  const taskX = `X022-${suffix}`;
  // 車両の状態は待機中にしておく（「タスクを持っている」ことだけで断られるのを確かめるため）
  await givenVehicle({ id: vehicleId, status: VehicleStatus.IDLE });
  await givenTask({ id: taskX, status, assignedVehicleId: vehicleId, startLocation: DOCK_A, targetLocation: DOCK_B });

  let taskY: string;
  if (how === '自動割り当て') {
    taskY = await createTask(operator, {});
    await expectWaiting(operator, taskY, NOTE_NO_VEHICLE);
  } else {
    taskY = `Y022-${suffix}`;
    await givenTask({ id: taskY, startLocation: DOCK_A, targetLocation: DOCK_B, autoAssign: false });
    const res = await operator.post('/tasks/assign', { taskId: taskY, vehicleId });
    expect(res.status).toBe(409);
    // 文言は DISPATCH-051 の「この車両は<理由>のため割り当てられません」（理由: ほかのタスクの担当中）
    expect(res.body).toEqual({ error: 'この車両はほかのタスクの担当中のため割り当てられません' });
  }
  // タスクYは車両Aに割り当てられず、車両AはタスクXだけを持ったままである
  expect((await testDb().task.findUniqueOrThrow({ where: { id: taskY } })).status).toBe(TaskStatus.PENDING);
  const held = await testDb().task.findMany({ where: { assignedVehicleId: vehicleId } });
  expect(held.map((t) => [t.id, t.status])).toEqual([[taskX, status]]);
  await world.flushCommands(operator);
  expect(world.vehicles.commandsFor(vehicleId)).toEqual([]);
});

// DISPATCH-022 の「書き込む直前の確かめ直し」：割り当てる前の確かめ（タスクを持っていない）を通ったあと、車両をロックして待っている間に、
// その車両がタスクXを持つ。テストが車両の行をロックして backend を止め、ロックの中で車両AにタスクXを持たせてから放す
// （src/dispatch/application/assignTask.ts の、車両をロックしたあとの「ほかのタスクの担当中」の確かめ）
test.each([
  { how: '自動割り当て' },
  { how: '手動の割り当て' },
] as const)('DISPATCH-022 書き込む直前に車両がタスクを持ったら、$howでも割り当てない', async ({ how }) => {
  const operator = await background();
  const suffix = how === '自動割り当て' ? 'auto' : 'manual';
  const vehicleId = `A022-late-${suffix}`;
  const taskX = `X022-late-${suffix}`;
  const taskY = `Y022-late-${suffix}`;
  await givenVehicle({ id: vehicleId });
  await givenTask({ id: taskY, startLocation: DOCK_A, targetLocation: DOCK_B, autoAssign: how === '自動割り当て' });

  // backend は割り当て先に車両Aを選び、車両の行のロックで待つ
  const { lock, pending } = await startAssignHeldAtVehicle(vehicleId, () =>
    how === '自動割り当て'
      ? operator.post<AutoRunBody & { error?: string }>('/dispatch/auto/run')
      : operator.post<AutoRunBody & { error?: string }>('/tasks/assign', { taskId: taskY, vehicleId }),
  );
  // その間に、車両AがタスクXを持つ（割り当て済み）
  await lock.commit((tx) => tx.task.create({ data: { id: taskX, title: 'タスクX', status: TaskStatus.ASSIGNED, assignedVehicleId: vehicleId } }));
  const res = await pending;

  if (how === '自動割り当て') {
    expect(res.body.assigned).toBe(0);
    expect(res.body.waiting[taskY]).toBe(NOTE_REDECIDING);
  } else {
    expect(res.status).toBe(409);
    expect(res.body).toEqual({ error: 'この車両はほかのタスクの担当中のため割り当てられません' });
  }
  // タスクYは車両Aに割り当てられず、車両AはタスクXだけを持ったままである
  expect((await testDb().task.findUniqueOrThrow({ where: { id: taskY } })).status).toBe(TaskStatus.PENDING);
  const held = await testDb().task.findMany({ where: { assignedVehicleId: vehicleId } });
  expect(held.map((t) => [t.id, t.status])).toEqual([[taskX, TaskStatus.ASSIGNED]]);
  await world.flushCommands(operator);
  expect(world.vehicles.commandsFor(vehicleId)).toEqual([]);
});

// 自動割り当てが車両を選んでから書き込むまでの間に、車両が異常停止中になる。
// テストが車両の行をロックして、backend を「選んだあと・書き込む前」（車両のロック）で止め、ロックの中で車両を異常停止中にしてから放す
test('DISPATCH-023 割り当てる直前に車両の状態が変わっていたら、割り当てない', async () => {
  const operator = await background();
  const vehicleId = 'A023';
  const taskId = 'X023';
  await givenVehicle({ id: vehicleId });
  await givenTask({ id: taskId, title: 'タスクX', startLocation: DOCK_A, targetLocation: DOCK_B });

  // Given 自動割り当ての見回りで、タスクXの割り当て先に車両Aが選ばれている（backend は車両Aのロックで待っている）
  const { lock, pending } = await startAutoRunHeldAtVehicle(operator, vehicleId);
  // When 割り当てを書き込む前に、車両Aが異常停止中になる
  await lock.commit((tx) => tx.vehicle.update({ where: { id: vehicleId }, data: { status: VehicleStatus.ERROR } }));
  const run = await pending;

  // Then タスクXは割り当て待ちのままで、待ちの理由は「割り当てを決め直しています」になる
  expect(run.body.assigned).toBe(0);
  expect(run.body.waiting[taskId]).toBe(NOTE_REDECIDING);
  // 次の見回り（1時間後）を待たずに、すぐ決め直す（決め直すと、空いている車両がいないので理由が変わる）
  await expectWaiting(operator, taskId, NOTE_NO_VEHICLE);
  // 失敗としては記録しない
  const logs = await testDb().vehicleLog.findMany({ where: { vehicleId, logLevel: LogLevel.ERROR } });
  expect(logs.map((l) => l.message)).not.toContainEqual(expect.stringContaining('自動割り当てに失敗しました'));
  await world.flushCommands(operator);
  expect(world.vehicles.commandsFor(vehicleId).filter((c) => c.type === 'TASK_ASSIGN')).toEqual([]);
});

// 自動割り当てが車両を選んでから書き込むまでの間に、タスクを取り消す。
// テストが車両の行をロックして backend を「選んだあと・書き込む前」で止め、その間に取り消し（タスクの行をロックする。車両の行には触れない）を通してから放す
test('DISPATCH-024 自動割り当てが書き込む前にタスクが取り消されたら、割り当てない', async () => {
  const operator = await background();
  const vehicleId = 'A024';
  const taskId = 'X024';
  await givenVehicle({ id: vehicleId });
  await givenTask({ id: taskId, title: 'タスクX', startLocation: DOCK_A, targetLocation: DOCK_B });

  // Given 自動割り当ての見回りで、タスクXの割り当て先に車両Aが選ばれている
  const { lock, pending } = await startAutoRunHeldAtVehicle(operator, vehicleId);
  // When 自動割り当てが書き込む前に、オペレーターがタスクXを取り消す
  const cancel = await operator.delete(`/tasks/${taskId}`);
  expect(cancel.status).toBe(200);
  await lock.commit();
  const run = await pending;

  // Then タスクXは取り消し済みのままで、割り当ては書き込まれない
  expect(run.body.assigned).toBe(0);
  expect(run.body.waiting[taskId]).toBe(NOTE_REDECIDING);
  const task = await testDb().task.findUniqueOrThrow({ where: { id: taskId } });
  expect(task).toMatchObject({ status: TaskStatus.CANCELLED, assignedVehicleId: null });
  // 自動割り当ては次の見回りを待たずに、すぐ決め直す（決め直すと、取り消したタスクは候補から消え、待ちの理由も消える）
  await eventually(async () => expect((await operator.get<AutoRunBody>('/dispatch/auto')).body.waiting[taskId]).toBeUndefined());
  // 失敗としては記録しない
  expect(await testDb().vehicleLog.findMany({ where: { vehicleId, logLevel: LogLevel.ERROR } })).toEqual([]);
});

// 書き込みを、同時の操作以外の理由で失敗させる：テスト用の DB に、そのタスクを割り当て済みにする書き込みだけを断るトリガーを置く
// （運行管理システムの外で起きる DB の失敗の代わり。中の部品は差し替えない）
test('DISPATCH-026 割り当てに失敗したら、エラーとして記録して待たせる', async () => {
  const operator = await background();
  const vehicleId = 'A026';
  const taskId = 'X026';
  await givenVehicle({ id: vehicleId });
  await givenTask({ id: taskId, title: 'タスクX', startLocation: DOCK_A, targetLocation: DOCK_B });
  const db = testDb();
  await db.$executeRawUnsafe(`
    CREATE OR REPLACE FUNCTION scenario_fail_assign() RETURNS trigger AS $$
    BEGIN
      IF NEW.id = '${taskId}' AND NEW.status = 'ASSIGNED' THEN RAISE EXCEPTION 'シナリオのテスト: 書き込みの失敗'; END IF;
      RETURN NEW;
    END $$ LANGUAGE plpgsql`);
  await db.$executeRawUnsafe('CREATE TRIGGER scenario_fail_assign BEFORE UPDATE ON tasks FOR EACH ROW EXECUTE FUNCTION scenario_fail_assign()');
  try {
    const run = await operator.post<AutoRunBody>('/dispatch/auto/run');
    expect(run.body.assigned).toBe(0);
    // タスクXは割り当て待ちのままで、待ちの理由は「割り当てに失敗しました…」
    await expectWaiting(operator, taskId, NOTE_FAILED);
    // 車両Aの記録に、異常として残る
    const logs = await db.vehicleLog.findMany({ where: { vehicleId } });
    expect(logs.map((l) => ({ level: l.logLevel, message: l.message }))).toContainEqual({
      level: LogLevel.ERROR,
      message: 'タスク [タスクX] の自動割り当てに失敗しました',
    });
    expect((await db.vehicle.findUniqueOrThrow({ where: { id: vehicleId } })).status).toBe(VehicleStatus.IDLE);
  } finally {
    await db.$executeRawUnsafe('DROP TRIGGER IF EXISTS scenario_fail_assign ON tasks');
    await db.$executeRawUnsafe('DROP FUNCTION IF EXISTS scenario_fail_assign()');
  }
});

// ---- 割り当ての受け取りの確かめ（DISPATCH-025・027〜029）----
// 「割り当ての命令から 5000 ミリ秒」は、割り当てたときにタスクの履歴に残る時刻で決まる。テストでは履歴の時刻を前にずらして用意する
const ACK_TIMEOUT_MS = 5000;
const WATCH_MS = 500; // 受け取りの見回りの間隔（src/dispatch/inbound/ackWatcher.ts）

/** タスクXを車両Aに割り当て、割り当ての命令を送ったことにする（assignedAgoMs 前に割り当てた） */
async function givenAssigned(vehicleId: string, taskId: string, assignedAgoMs: number, vehicle: Parameters<typeof givenVehicle>[0] = { id: vehicleId }) {
  await givenVehicle({ ...vehicle, id: vehicleId, status: vehicle.status ?? VehicleStatus.RUNNING });
  await givenTask({ id: taskId, title: `タスク${taskId}`, status: TaskStatus.ASSIGNED, assignedVehicleId: vehicleId, startLocation: DOCK_A, targetLocation: DOCK_B });
  await testDb().taskHistory.create({
    data: { taskId, status: TaskStatus.ASSIGNED, note: `割り当て: 車両 [${vehicleId}] にタスクが配車されました`, timestamp: new Date(Date.now() - assignedAgoMs) },
  });
}

const historyNotes = async (taskId: string) => (await testDb().taskHistory.findMany({ where: { taskId }, orderBy: { id: 'asc' } })).map((h) => h.note);
const vehicleLogs = async (vehicleId: string) =>
  (await testDb().vehicleLog.findMany({ where: { vehicleId }, orderBy: { id: 'asc' } })).map((l) => ({ level: l.logLevel, message: l.message }));
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** 割り当て待ちに戻ったことを、中止の命令が届いたことで確かめる */
async function waitReturned(vehicleId: string, taskId: string) {
  await world.vehicles.waitForCommand(vehicleId, (c) => c.action === 'CANCEL_TASK' && c.taskId === taskId, ACK_TIMEOUT_MS);
  await eventually(async () => expect((await testDb().task.findUniqueOrThrow({ where: { id: taskId } })).status).toBe(TaskStatus.PENDING));
}

test('DISPATCH-025 割り当ての命令のあと、車両から実行中の知らせが届いたら、受け取れたとして記録する', async () => {
  // 3000 ミリ秒前に割り当てた（まだ 5000 ミリ秒たっていない）
  await givenAssigned('A025', 'X025', 3000);

  await world.vehicles.taskProgress('A025', { taskId: 'X025', status: 'IN_PROGRESS', phase: 'TO_START', progress: 0, message: '' });

  await eventually(async () => expect((await testDb().task.findUniqueOrThrow({ where: { id: 'X025' } })).status).toBe(TaskStatus.IN_PROGRESS));
  await eventually(async () => expect(await vehicleLogs('A025')).toContainEqual({ level: LogLevel.INFO, message: '車両 A025 がタスク [タスクX025] を受け取りました' }));
  // 割り当てから 5000 ミリ秒を過ぎても、割り当て待ちに戻らない（見回りを2回待つ）
  await testDb().taskHistory.updateMany({ where: { taskId: 'X025', status: TaskStatus.ASSIGNED }, data: { timestamp: new Date(Date.now() - ACK_TIMEOUT_MS - 1000) } });
  await pause(WATCH_MS * 2 + 200);
  expect(await testDb().task.findUniqueOrThrow({ where: { id: 'X025' } })).toMatchObject({ status: TaskStatus.IN_PROGRESS, assignedVehicleId: 'A025' });
  expect(world.vehicles.commandsFor('A025').filter((c) => c.action === 'CANCEL_TASK')).toEqual([]);
});

test.each([
  { reason: '命令だけ届かない', key: 'lost', status: VehicleStatus.RUNNING },
  { reason: '車両とつながっていない', key: 'offline', status: VehicleStatus.OFFLINE },
])('DISPATCH-027 割り当ての命令から 5000 ミリ秒、車両の受け取りが確かめられなければ（$reason）、割り当て待ちに戻して中止の命令を送る', async ({ key, status }) => {
  await background();
  const a = `A027${key}`;
  const x = `X027${key}`;
  // 車両Aは電池が少ないので、戻したあとの自動割り当てでは選ばれない。車両Bが選ばれる
  await givenAssigned(a, x, ACK_TIMEOUT_MS + 1000, { id: a, status, batteryLevel: BATT_MIN_PCT - 10, currentX: DOCK_A_XY.x, currentY: DOCK_A_XY.y });
  await givenVehicle({ id: `B027${key}`, currentX: DOCK_A_XY.x + 1, currentY: DOCK_A_XY.y });

  // 念のため、車両Aに中止の命令（タスクXの ID）が送られる
  await world.vehicles.waitForCommand(a, (c) => c.action === 'CANCEL_TASK' && c.taskId === x, ACK_TIMEOUT_MS);
  // タスクの履歴と車両Aの記録に残る
  await eventually(async () => expect(await historyNotes(x)).toContain(`車両 ${a} の受け取りが確かめられないため、割り当て待ちに戻しました`));
  expect(await vehicleLogs(a)).toContainEqual({ level: LogLevel.WARN, message: `タスク [タスク${x}] の受け取りが確かめられないため、割り当て待ちに戻しました` });
  // 車両Aの状態は、タスクの側では変えない
  expect((await testDb().vehicle.findUniqueOrThrow({ where: { id: a } })).status).toBe(status);
  // 見回りを待たずに自動割り当てが走り、車両Bに割り当てる（定期の見回りはテストの中では1時間）
  await expectAssigned(x, `B027${key}`);
  const returned = (await testDb().taskHistory.findMany({ where: { taskId: x }, orderBy: { id: 'asc' } })).find((h) => h.note?.includes('受け取りが確かめられない'));
  expect(returned?.status).toBe(TaskStatus.PENDING);
});

test('DISPATCH-029 割り当て待ちに戻してから 5000 ミリ秒のうちに、その車両から届いた進捗は、行き違いとして無視する', async () => {
  await givenAssigned('A029', 'X029', ACK_TIMEOUT_MS + 1000);
  await waitReturned('A029', 'X029');
  const notesBefore = await historyNotes('X029');
  const logsBefore = await vehicleLogs('A029');
  const commandsBefore = world.vehicles.commandsFor('A029').length;

  await world.vehicles.taskProgress('A029', { taskId: 'X029', status: 'IN_PROGRESS', phase: 'TO_START', progress: 10, message: '' });
  await pause(1000); // 無視するので、処理し終わったことを示すものが無い。少し待つ

  expect(await testDb().task.findUniqueOrThrow({ where: { id: 'X029' } })).toMatchObject({ status: TaskStatus.PENDING, assignedVehicleId: null });
  expect(await historyNotes('X029')).toEqual(notesBefore);
  expect(await vehicleLogs('A029')).toEqual(logsBefore);
  expect(world.vehicles.commandsFor('A029')).toHaveLength(commandsBefore);
  expect(world.devLog.records()).not.toContainEqual(expect.objectContaining({ event: 'TASK_PROGRESS_IGNORED', taskId: 'X029' }));
});

test('DISPATCH-028 割り当て待ちに戻してから 5000 ミリ秒を過ぎても、その車両がタスクを進めていたら、異常として緊急停止の命令を送る', { timeout: 20000 }, async () => {
  const operator = await world.api.loginAs('OPERATOR');
  const screen = await world.openScreen(operator);
  await givenAssigned('A028', 'X028', ACK_TIMEOUT_MS + 1000);
  await waitReturned('A028', 'X028');
  await pause(ACK_TIMEOUT_MS + 500); // 戻してから 5000 ミリ秒を過ぎる

  await world.vehicles.taskProgress('A028', { taskId: 'X028', status: 'IN_PROGRESS', phase: 'TO_START', progress: 10, message: '' });

  const message = '車両 A028 が、割り当て待ちに戻したタスク [タスクX028] を進めています';
  // 異常として記録し、画面に出る
  expect(await screen.waitForEvent<Record<string, unknown>>('log:new', (p) => p.vehicleId === 'A028' && p.message === message)).toMatchObject({ level: 'ERROR' });
  await eventually(async () => expect(await vehicleLogs('A028')).toContainEqual({ level: LogLevel.ERROR, message }));
  // 車両Aに緊急停止の命令が送られる
  await world.vehicles.waitForCommand('A028', (c) => c.action === 'EMERGENCY_STOP');
  expect((await testDb().task.findUniqueOrThrow({ where: { id: 'X028' } })).status).toBe(TaskStatus.PENDING);
});

// ---- 空いている車両の条件（DISPATCH-016・018）----

/** 車両Aを <状態> にする（車両Aのほかに車両は置かない） */
type BlockedRow = { state: string; key: string; given: (vehicleId: string, operator: ApiClient) => Promise<unknown> };

/** 画面から緊急停止を押した直後にする（車両から異常停止中が返ってくる前。車両の状態はまだ待機中） */
async function givenLatchedEstop(vehicleId: string, operator: ApiClient) {
  await givenVehicle({ id: vehicleId });
  const screen = await world.openScreen(operator);
  expect(await screen.emit('manual_emergency_stop', { vehicleId })).toEqual({ ok: true });
  await world.vehicles.waitForCommand(vehicleId, (c) => c.action === 'EMERGENCY_STOP');
  expect((await testDb().vehicle.findUniqueOrThrow({ where: { id: vehicleId } })).status).toBe(VehicleStatus.IDLE);
}

/** 画面で「操縦を始める」を押した */
async function givenManualDriving(vehicleId: string, operator: ApiClient) {
  await givenVehicle({ id: vehicleId });
  const screen = await world.openScreen(operator);
  expect(await screen.emit('manual_drive_start', { vehicleId })).toEqual({ ok: true });
  return screen;
}

const blockedRows: BlockedRow[] = [
  { state: '通信断', key: 'offline', given: (id) => givenVehicle({ id, status: VehicleStatus.OFFLINE }) },
  { state: '異常停止中', key: 'error', given: (id) => givenVehicle({ id, status: VehicleStatus.ERROR }) },
  { state: '解除待ちの緊急停止がある（車両がまだ異常停止中でなくても）', key: 'estop', given: givenLatchedEstop },
  ...[TaskStatus.ASSIGNED, TaskStatus.IN_PROGRESS].map((status) => ({
    state: `割り当て済みか実行中のタスクを持っている（${status === TaskStatus.ASSIGNED ? '割り当て済み' : '実行中'}）`,
    key: `busy-${status}`,
    // 車両の状態は待機中にしておく（「タスクを持っている」ことだけで選ばれないのを確かめるため）
    given: async (id: string) => {
      await givenVehicle({ id });
      await givenTask({ id: `Z016-${status}`, status, assignedVehicleId: id, startLocation: DOCK_A, targetLocation: DOCK_B });
    },
  })),
  { state: '手動操縦中', key: 'manual', given: givenManualDriving },
  { state: `電池 19%（割り当てない電池残量 ${BATT_MIN_PCT}% 未満）`, key: 'battery', given: (id) => givenVehicle({ id, batteryLevel: 19 }) },
  {
    state: '最後の定期報告から 3001 ミリ秒たっている',
    key: 'heartbeat',
    given: (id) => givenVehicle({ id, lastHeartbeat: new Date(Date.now() - 3001) }),
  },
  { state: '作業中', key: 'running', given: (id) => givenVehicle({ id, status: VehicleStatus.RUNNING }) },
  {
    state: '地点へ移動などの途中',
    key: 'moving',
    // 車両の定期報告で、地点へ移動の途中（行き先あり）と知らせてくる。車両の状態は待機中のまま（作業中の行と見分けるため）。
    // 届いたことは、電池の値が変わったことで確かめる
    given: async (id) => {
      await givenVehicle({ id, batteryLevel: 80, currentX: DOCK_A_XY.x, currentY: DOCK_A_XY.y });
      await world.vehicles.telemetry(id, { status: 'IDLE', battery: 81, x: DOCK_A_XY.x, y: DOCK_A_XY.y, theta: 0, mapId: MAP_ID, taskId: null, goal: DOCK_B, queued: 0 });
      await eventually(async () => expect((await testDb().vehicle.findUniqueOrThrow({ where: { id } })).batteryLevel).toBe(81));
    },
  },
  {
    state: `充電場所で待機していて、電池 29%（バッテリー警告 ${BATT_WARN_PCT}% 未満）`,
    key: 'charging',
    given: (id) => givenVehicle({ id, status: VehicleStatus.CHARGING, batteryLevel: 29 }),
  },
  { state: '別の地図 warehouse_a にいる', key: 'other-map', given: (id) => givenVehicle({ id, currentMapId: 'warehouse_a' }) },
];

test.each(blockedRows)('DISPATCH-016 車両が $state なら、自動では割り当てない', async ({ key, given }) => {
  const operator = await background();
  const vehicleId = `A016-${key}`;
  // Given 車両Aは <状態> である。ほかに車両はいない
  await given(vehicleId, operator);
  expect((await testDb().vehicle.findMany()).map((v) => v.id)).toEqual([vehicleId]);

  // When 出発地 Dock-A のタスクができる
  const taskId = await createTask(operator, {});

  // Then タスクは割り当て待ちのままで、待ちの理由は「空いている車両がありません」になる
  await expectWaiting(operator, taskId, NOTE_NO_VEHICLE);
  expect((await testDb().task.findUniqueOrThrow({ where: { id: taskId } })).assignedVehicleId).toBeNull();
  await world.flushCommands(operator);
  expect(world.vehicles.commandsFor(vehicleId).filter((c) => c.type === 'TASK_ASSIGN')).toEqual([]);
});

test('DISPATCH-018 地図を知らせてこない車両は、今の地図にいるものとみなす', async () => {
  const operator = await background();
  // Given 車両A（待機中、電池80%、地図が不明）だけがいる
  await givenVehicle({ id: 'A018', status: VehicleStatus.IDLE, batteryLevel: 80, currentMapId: null });
  // When 出発地 Dock-A のタスクができる
  const taskId = await createTask(operator, {});
  // Then タスクは車両Aに割り当てられる
  await expectAssigned(taskId, 'A018');
});

// ---- 見回りを待たずに割り当てるきっかけ（DISPATCH-021）----
// テストの中では、定期の見回りは1時間ごと（test/support/setupEnv.ts）なので、テストの間には走らない（「前回の見回りから、まだ3秒たっていない」）。
// 各行は、まず「今すぐ割り当て」でタスクXが割り当て待ちのままになることを確かめ（タスクの作成の行を除く）、
// そのあと、<きっかけ> が起きるまで車両Aを使えないようにしておく。だから割り当てが起きれば、それは <きっかけ> が起こしたものと分かる

type TriggerIds = { vehicleId: string; taskX: string; taskY: string };
type TriggerRow = {
  trigger: string;
  key: string;
  /** <きっかけ>が起きると、タスクXを車両Aに割り当てられるようになる状態にする（タスクXの用意を含む） */
  given: (ids: TriggerIds, operator: ApiClient) => Promise<void>;
  /** <きっかけ>を起こす。タスクXを作るきっかけなら、そのタスクの ID を返す */
  when: (ids: TriggerIds, operator: ApiClient) => Promise<string | void>;
};

/** 「今すぐ割り当て」を押して、タスクXが割り当て待ちのままになることを確かめる（note は待ちの理由。理由が出ないなら undefined） */
async function expectStillWaiting(operator: ApiClient, taskX: string, note: string | undefined) {
  const run = await operator.post<AutoRunBody>('/dispatch/auto/run');
  expect(run.status).toBe(200);
  expect(run.body.assigned).toBe(0);
  expect(run.body.waiting[taskX]).toBe(note);
  expect((await testDb().task.findUniqueOrThrow({ where: { id: taskX } })).status).toBe(TaskStatus.PENDING);
}

/** 割り当て待ちのタスクX（自動割り当ての対象）を置く */
const givenTaskX = (taskX: string, extra: Partial<Parameters<typeof givenTask>[0]> = {}) =>
  givenTask({ id: taskX, title: 'タスクX', startLocation: DOCK_A, targetLocation: DOCK_B, ...extra });

/** 車両Aが、タスクY（実行中）の担当中である */
async function givenBusyWithY({ vehicleId, taskX, taskY }: TriggerIds, vehicleStatus: VehicleStatus) {
  await givenVehicle({ id: vehicleId, status: vehicleStatus });
  await givenTask({ id: taskY, title: 'タスクY', status: TaskStatus.IN_PROGRESS, assignedVehicleId: vehicleId, startLocation: DOCK_A, targetLocation: DOCK_B });
  await givenTaskX(taskX);
}

const triggerRows: TriggerRow[] = [
  {
    trigger: 'タスクができる',
    key: 'create',
    // 空いている車両Aがいて、割り当て待ちのタスクはまだ無い。このきっかけでは、作ったタスクがタスクX
    given: async ({ vehicleId }, operator) => {
      await givenVehicle({ id: vehicleId });
      const run = await operator.post<AutoRunBody>('/dispatch/auto/run');
      expect(run.body).toMatchObject({ assigned: 0, waiting: {} });
    },
    when: (_ids, operator) => createTask(operator, {}),
  },
  {
    trigger: 'タスクの内容を変える（自動割り当ての対象にする）',
    key: 'edit',
    given: async ({ vehicleId, taskX }, operator) => {
      await givenVehicle({ id: vehicleId });
      await givenTaskX(taskX, { autoAssign: false });
      await expectStillWaiting(operator, taskX, undefined);
    },
    when: async ({ taskX }, operator) => {
      expect((await operator.patch(`/tasks/${taskX}`, { autoAssign: true })).status).toBe(200);
    },
  },
  {
    trigger: 'タスクの状態を変える（車両Aの担当のタスクYを手で完了にする）',
    key: 'status',
    given: async (ids, operator) => {
      await givenBusyWithY(ids, VehicleStatus.RUNNING);
      await expectStillWaiting(operator, ids.taskX, NOTE_NO_VEHICLE);
    },
    when: async ({ taskY }, operator) => {
      expect((await operator.patch(`/tasks/${taskY}`, { status: TaskStatus.COMPLETED })).status).toBe(200);
    },
  },
  {
    trigger: 'タスクを中止して車両が空く',
    key: 'abort',
    given: async (ids, operator) => {
      await givenBusyWithY(ids, VehicleStatus.RUNNING);
      await expectStillWaiting(operator, ids.taskX, NOTE_NO_VEHICLE);
    },
    when: async ({ taskY }, operator) => {
      expect((await operator.delete(`/tasks/${taskY}`)).status).toBe(200);
    },
  },
  // 車両の状態の写しは待機中にしておく（終わりの知らせのあとに届く定期報告は、次の行の「車両の状態が変わる」のきっかけになるため）
  ...(['COMPLETED', 'FAILED', 'CANCELLED'] as const).map(
    (status): TriggerRow => ({
      trigger: `車両からタスクの${{ COMPLETED: '完了', FAILED: '失敗', CANCELLED: '中止' }[status]}が届く`,
      key: `vehicle-${status}`,
      given: async (ids, operator) => {
        await givenBusyWithY(ids, VehicleStatus.IDLE);
        await expectStillWaiting(operator, ids.taskX, NOTE_NO_VEHICLE);
      },
      when: async ({ vehicleId, taskY }) => {
        await world.vehicles.taskProgress(vehicleId, { taskId: taskY, status, phase: 'TO_TARGET', progress: 100, message: '' });
      },
    }),
  ),
  {
    trigger: '車両の状態が変わる（充電中から待機中になる）',
    key: 'vehicle-status',
    // 充電中で電池 25%（バッテリー警告 30% 未満）なので使えない。待機中になれば、割り当てない電池残量 20% 以上なので使える
    given: async ({ vehicleId, taskX }, operator) => {
      await givenVehicle({ id: vehicleId, status: VehicleStatus.CHARGING, batteryLevel: 25, currentX: DOCK_A_XY.x, currentY: DOCK_A_XY.y });
      await givenTaskX(taskX);
      await expectStillWaiting(operator, taskX, NOTE_NO_VEHICLE);
    },
    when: async ({ vehicleId }) => {
      await world.vehicles.telemetry(vehicleId, { status: 'IDLE', battery: 25, x: DOCK_A_XY.x, y: DOCK_A_XY.y, theta: 0, mapId: MAP_ID });
    },
  },
  (() => {
    // 操縦を終えるのは、操縦を始めた画面（ほかの画面から終わりを送っても、操縦は終わらない）
    let driver: Awaited<ReturnType<typeof givenManualDriving>> | undefined;
    return {
      trigger: '手動操縦が終わる',
      key: 'manual-end',
      given: async ({ vehicleId, taskX }: TriggerIds, operator: ApiClient) => {
        driver = await givenManualDriving(vehicleId, operator);
        await givenTaskX(taskX);
        await expectStillWaiting(operator, taskX, NOTE_NO_VEHICLE);
      },
      when: async ({ vehicleId }: TriggerIds) => {
        expect(await driver!.emit('manual_drive_end', { vehicleId })).toEqual({ ok: true });
      },
    };
  })(),
  {
    trigger: '設定が変わる（割り当てない電池残量を下げる）',
    key: 'settings',
    // 電池 15% は、割り当てない電池残量 20% 未満なので使えない。管理者が 10% に下げれば使える
    given: async ({ vehicleId, taskX }, operator) => {
      await givenVehicle({ id: vehicleId, batteryLevel: 15 });
      await givenTaskX(taskX);
      await expectStillWaiting(operator, taskX, NOTE_NO_VEHICLE);
    },
    when: async () => {
      const admin = await world.api.loginAs('ADMIN');
      expect((await admin.post('/settings/direct', { key: 'battMin', value: '10', signature: TEST_PASSWORD })).status).toBe(201);
    },
  },
  {
    trigger: 'オペレーターが「今すぐ割り当て」を押す',
    key: 'run-now',
    // 異常停止中の車両Aが、待機中に戻る。DB を直接書き換えるので、ほかのきっかけは起きない
    given: async ({ vehicleId, taskX }, operator) => {
      await givenVehicle({ id: vehicleId, status: VehicleStatus.ERROR });
      await givenTaskX(taskX);
      await expectStillWaiting(operator, taskX, NOTE_NO_VEHICLE);
      await testDb().vehicle.update({ where: { id: vehicleId }, data: { status: VehicleStatus.IDLE } });
      expect((await testDb().task.findUniqueOrThrow({ where: { id: taskX } })).status).toBe(TaskStatus.PENDING);
    },
    when: async (_ids, operator) => {
      const run = await operator.post<AutoRunBody>('/dispatch/auto/run');
      expect(run.body.assigned).toBe(1);
    },
  },
];

test.each(triggerRows)('DISPATCH-021 $trigger が起きたら、見回りを待たずに割り当てる', async ({ key, given, when }) => {
  const operator = await background();
  const ids = { vehicleId: `A021-${key}`, taskX: `X021-${key}`, taskY: `Y021-${key}` };
  // 前回の見回りから、まだ3秒たっていない（定期の見回りは、テストの中では1時間ごと）
  expect((await operator.get<{ intervalMs: number }>('/dispatch/auto')).body.intervalMs).toBeGreaterThanOrEqual(ONE_HOUR_MS);

  // Given 割り当て待ちのタスクXがあり、<きっかけ>が起きると、タスクXを車両Aに割り当てられるようになる
  await given(ids, operator);
  // When <きっかけ>
  const taskX = (await when(ids, operator)) ?? ids.taskX;
  // Then 次の見回りを待たずに、タスクXは車両Aに割り当てられる
  await expectAssigned(taskX, ids.vehicleId);
});
