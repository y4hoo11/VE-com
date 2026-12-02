// spec/dispatch/auto-assign.feature のシナリオのテスト。外の窓口（HTTP の API・MQTT・画面の Socket.IO・DB）だけを通す（docs/architecture.md の 16.1）。
// 自動割り当ては、API でタスクを作るとその場で走る（定期の見回りはテストの中では1時間にしてある）。
// 「自動割り当てが走る」は、オペレーターの「今すぐ割り当て」（POST /api/dispatch/auto/run）で起こす。
// 割り当ての決め方そのものの境目（ちょうど 3000 ミリ秒・予定日時ちょうど）は、時計を止められる単体テスト（src/dispatch/autoDispatchPlan.scenarios.test.ts）でも確かめている
//
// 書いていないもの：
//   - DISPATCH-020（3秒ごとの見回り）… 時間が過ぎることが条件。時計のポートを入れるまでは src/dispatch/autoDispatchService.test.ts に残す（16.1 の「時計」）
import { expect, test } from 'vitest';
import { LogLevel, TaskStatus, VehicleStatus } from '@prisma/client';
import { eventually, givenSetting, givenTask, givenVehicle, setupScenario, testDb, type ApiClient } from '../../support';
import { NOTE_REDECIDING, raceAutoDispatchAndCancel, startAfter, sweep, type AutoRunBody, type CancelRaceOrder } from './races';

const world = setupScenario();

// Background
const BATT_MIN_PCT = 20; // 割り当てない電池残量
const BATT_WARN_PCT = 30; // バッテリー警告
const MAP_ID = 'demo_map';
const DOCK_A = 'Dock-A'; // (0, 0)
const DOCK_B = 'Dock-B'; // (10, 0)

const NOTE_NO_VEHICLE = '空いている車両がありません';
const NOTE_SCHEDULED = '予定日時になったら割り当てます';
const NOTE_FAILED = '割り当てに失敗しました（サーバーのログを確認してください）';
const ONE_HOUR_MS = 60 * 60 * 1000;

/** Background：自動割り当て ON、割り当てない電池残量 20%・バッテリー警告 30%、地図 demo_map（地点は test/support/fixtures）。ブローカーには setupScenario がつないでいる */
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
  await givenVehicle({ id: 'A001', currentX: distanceAM, currentY: 0, batteryLevel: batteryPct, currentMapId: MAP_ID });
  await givenVehicle({ id: 'B001', currentX: distanceBM, currentY: 0, batteryLevel: batteryPct, currentMapId: MAP_ID });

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
  // Station-1 は (5, 5)。車両Aまで 3m、車両Bまで 6m
  await givenVehicle({ id: 'A062', currentX: 5, currentY: 8, batteryLevel: 40 });
  await givenVehicle({ id: 'B062', currentX: 5, currentY: -1, batteryLevel: 90 });
  const taskId = await createTask(operator, { startLocation: 'Station-1' });
  await expectAssigned(taskId, 'A062');
});

test('DISPATCH-002 距離が同じなら電池の多い車両を選ぶ', async () => {
  const operator = await background();
  await givenVehicle({ id: 'A002', currentX: 0, currentY: 5, batteryLevel: 60 });
  await givenVehicle({ id: 'B002', currentX: 0, currentY: -5, batteryLevel: 90 });
  const taskId = await createTask(operator, {});
  await expectAssigned(taskId, 'B002');
});

test('DISPATCH-003 距離も電池も同じなら、車両の一覧で先に来た方に割り当てる', async () => {
  const operator = await background();
  // 車両の一覧（運行管理システムが DB から読み出した順）で、先に登録した車両Aが先に来る
  await givenVehicle({ id: 'A003', currentX: 0, currentY: 5, batteryLevel: 80 });
  await givenVehicle({ id: 'B003', currentX: 0, currentY: -5, batteryLevel: 80 });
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
  // 本物の時計なので、割り当てを決める時点では「今」をわずかに過ぎている（ちょうどの境目は autoDispatchPlan.scenarios.test.ts）
  const taskId = await createTask(operator, { scheduledAt: new Date().toISOString() });
  await expectAssigned(taskId, 'A060');
});

test('DISPATCH-010 出発地が今の地図に無いタスクは待つ', async () => {
  const operator = await background();
  await givenVehicle({ id: 'A010' });
  const taskId = await createTask(operator, { startLocation: 'Station-9' });
  await expectWaiting(operator, taskId, `出発地「Station-9」が地図 ${MAP_ID} にありません`);
});

test('DISPATCH-011 目的地が今の地図に無いタスクは待つ', async () => {
  const operator = await background();
  await givenVehicle({ id: 'A011' });
  const taskId = await createTask(operator, { startLocation: DOCK_A, targetLocation: 'Station-9' });
  await expectWaiting(operator, taskId, `目的地「Station-9」が地図 ${MAP_ID} にありません`);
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
// ちょうど 3000 ミリ秒の境目は autoDispatchPlan.scenarios.test.ts（時計を止めた単体テスト）で確かめている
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
    // 文言は DISPATCH-051 の「この車両は<理由>のため割り当てられません」（理由: ほかのタスクを持っている）
    expect(res.body).toEqual({ error: 'この車両はほかのタスクを持っているのため割り当てられません' });
  }
  // タスクYは車両Aに割り当てられず、車両AはタスクXだけを持ったままである
  expect((await testDb().task.findUniqueOrThrow({ where: { id: taskY } })).status).toBe(TaskStatus.PENDING);
  const held = await testDb().task.findMany({ where: { assignedVehicleId: vehicleId } });
  expect(held.map((t) => [t.id, t.status])).toEqual([[taskX, status]]);
  await world.flushCommands(operator);
  expect(world.vehicles.commandsFor(vehicleId)).toEqual([]);
});

// 自動割り当てが車両を選んでから書き込むまでの間に、車両から緊急停止の知らせ（異常停止中になる）を届ける。
// 外から「選んだあと・書き込む前」を狙うことはできないので、知らせを送るずれを変えながらくり返し、その順番が起きるまで回す
test('DISPATCH-023 割り当てる直前に車両の状態が変わっていたら、割り当てない', async () => {
  const operator = await background();
  const MAX_TRIES = 160;
  const seen = new Set<string>();
  for (let i = 0; i < MAX_TRIES && !seen.has('after-plan'); i++) {
    const vehicleId = `A023-${i}`;
    const taskId = `X023-${i}`;
    await givenVehicle({ id: vehicleId });
    await givenTask({ id: taskId, title: `タスク${taskId}`, startLocation: DOCK_A, targetLocation: DOCK_B });

    // 知らせは「今すぐ割り当て」を押してから 10〜40 ミリ秒あとに送る（手元で測ると、選んだあと・書き込む前に届くのは 12〜36 ミリ秒のときだった）
    const [run] = await Promise.all([
      operator.post<AutoRunBody>('/dispatch/auto/run'),
      startAfter(sweep(i, 10, 40), () => world.vehicles.emergency(vehicleId, { code: 'ESTOP_BUTTON', reason: '非常停止ボタン' })),
    ]);
    const task = await testDb().task.findUniqueOrThrow({ where: { id: taskId } });

    if (task.status === TaskStatus.ASSIGNED) {
      // 書き込んだあとに異常停止中になった（このシナリオの順番ではない）
      seen.add('assign-first');
      continue;
    }
    expect(task.status).toBe(TaskStatus.PENDING);
    if (run.body.waiting[taskId] === NOTE_REDECIDING) {
      // 選んだあと・書き込む前に異常停止中になった：割り当てず「割り当てを決め直しています」で待たせる
      seen.add('after-plan');
      expect(run.body.assigned).toBe(0);
      // 次の見回り（1時間後）を待たずに、すぐ決め直す（決め直すと、空いている車両がいないので理由が変わる）
      await expectWaiting(operator, taskId, NOTE_NO_VEHICLE);
      // 失敗としては記録しない
      const logs = await testDb().vehicleLog.findMany({ where: { vehicleId, logLevel: LogLevel.ERROR } });
      expect(logs.map((l) => l.message)).not.toContainEqual(expect.stringContaining('自動割り当てに失敗しました'));
      await world.flushCommands(operator);
      expect(world.vehicles.commandsFor(vehicleId).filter((c) => c.type === 'TASK_ASSIGN')).toEqual([]);
    } else {
      // 選ぶ前に異常停止中になった：空いている車両がない
      seen.add('before-plan');
      await expectWaiting(operator, taskId, NOTE_NO_VEHICLE);
    }
    // 次の回の邪魔にならないよう、このタスクを片付ける（次の回のタスクより先に作ったので、残すと先に割り当てられる）
    expect((await operator.delete(`/tasks/${taskId}`)).status).toBe(200);
  }
  console.info(`[DISPATCH-023] 起きた順番: ${[...seen].join('・')}`);
  expect(seen).toContain('after-plan');
}, 60000);

test('DISPATCH-024 自動割り当てが書き込む前にタスクが取り消されたら、割り当てない', async () => {
  const operator = await background();
  const vehicleId = 'A024';
  await givenVehicle({ id: vehicleId });
  const MAX_TRIES = 80;
  const seen = new Set<CancelRaceOrder>();
  for (let i = 0; i < MAX_TRIES && !seen.has('after-plan'); i++) {
    const taskId = `X024-${i}`;
    const { order, run, cancel } = await raceAutoDispatchAndCancel(operator, { vehicleId, taskId, i });
    seen.add(order);
    expect(cancel.status).toBe(200);
    expect((await testDb().task.findUniqueOrThrow({ where: { id: taskId } })).status).toBe(TaskStatus.CANCELLED);
    if (order !== 'after-plan') continue;
    // タスクXは取り消し済みのままで、割り当ては書き込まれない
    expect(run.body.assigned).toBe(0);
    const task = await testDb().task.findUniqueOrThrow({ where: { id: taskId } });
    expect(task.assignedVehicleId).toBeNull();
    // 自動割り当ては次の見回りを待たずに、すぐ決め直す（決め直すと、取り消したタスクは候補から消え、待ちの理由も消える）
    await eventually(async () => expect((await operator.get<AutoRunBody>('/dispatch/auto')).body.waiting[taskId]).toBeUndefined());
    // 失敗としては記録しない
    const logs = await testDb().vehicleLog.findMany({ where: { vehicleId, logLevel: LogLevel.ERROR } });
    expect(logs).toEqual([]);
  }
  console.info(`[DISPATCH-024] 起きた順番: ${[...seen].join('・')}`);
  expect(seen).toContain('after-plan');
}, 60000);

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
