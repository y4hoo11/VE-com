// spec/fleet-monitoring/vehicle-status.feature のシナリオのテスト。外の窓口（HTTP の API・MQTT・画面の Socket.IO・DB）だけを通す（docs/architecture.md の 16.1）
// シナリオはまだ @未確認（人間が仕分けていない）。ここでは、層に分ける前の今の動きを固定するために書いた。
// シナリオの無いところ（telemetry の追加項目・経路・障害物の距離・地図の切り替えの結果を画面へ流す、など）は「（今の動き）」の名前で書く
//
// 書いていないもの：
//   - FLEET-022 の「5秒ちょうど」の境目 … 本物の時計なので、最後の定期報告を 10 秒前にして起こす（境目は domain の単体テスト）
//   - MQTT のブローカーとの接続が切れたときの返事（緊急停止・解除の「まだ車両に届いていません」）… テストの中でブローカーとの接続だけを切る手段が無い
import { expect, test } from 'vitest';
import { LogLevel, TaskStatus, VehicleStatus } from '@prisma/client';
import { eventually, givenSetting, givenTask, givenVehicle, setupScenario, testDb } from '../../support';

const world = setupScenario();

const OFFLINE_AFTER_MS = 5000;
const LOG_BACK_ONLINE = '通信が戻ったため、オンラインに戻しました';
const LOG_PC1_LOST = '自律走行PC との接続が切れたため、オフラインにしました';
const LOG_HEARTBEAT_LOST = `定期報告が${OFFLINE_AFTER_MS / 1000}秒以上届かないため、オフラインにしました`;

const vehicle = (id: string) => testDb().vehicle.findUnique({ where: { id } });
const logsOf = async (id: string) =>
  (await testDb().vehicleLog.findMany({ where: { vehicleId: id }, orderBy: { id: 'asc' } })).map((l) => ({ level: l.logLevel, message: l.message }));
/** 最後の定期報告を、オフライン検知の時間より前にする */
const longAgo = () => new Date(Date.now() - OFFLINE_AFTER_MS * 2);

const STATUS_ROWS = [
  ['待機中', VehicleStatus.IDLE],
  ['作業中', VehicleStatus.RUNNING],
  ['充電場所で待機', VehicleStatus.CHARGING],
  ['異常停止中', VehicleStatus.ERROR],
] as const;

// ---- 車両から届いた定期報告の状態を、そのまま写す ----

test('FLEET-001 未登録の車両から定期報告が届いたら、登録する', async () => {
  const id = 'AGV-51';
  await world.vehicles.telemetry(id, { battery: 70, name: '5号機' });
  const v = await eventually(async () => {
    const found = await vehicle(id);
    expect(found).not.toBeNull();
    return found!;
  });
  expect({ status: v.status, batteryLevel: v.batteryLevel, name: v.name }).toEqual({ status: VehicleStatus.IDLE, batteryLevel: 70, name: '5号機' });
});

test.each(STATUS_ROWS)('FLEET-007 未登録の車両から、状態は %s だという定期報告が届いたら、その状態で登録する', async (_label, status) => {
  const id = `AGV-07-${status}`;
  await world.vehicles.telemetry(id, { status });
  await eventually(async () => expect((await vehicle(id))?.status).toBe(status));
});

test.each([
  ['待機中', VehicleStatus.IDLE, VehicleStatus.RUNNING],
  ['作業中', VehicleStatus.RUNNING, VehicleStatus.IDLE],
  ['待機中', VehicleStatus.IDLE, VehicleStatus.CHARGING],
])('FLEET-002 %s の車両が状態 %s を送信したら、その状態にする', async (_label, now, sent) => {
  const id = `A002-${now}-${sent}`;
  await givenVehicle({ id, status: now, lastHeartbeat: longAgo() });
  const before = new Date();
  await world.vehicles.telemetry(id, { status: sent });
  const v = await eventually(async () => {
    const found = (await vehicle(id))!;
    expect(found.status).toBe(sent);
    return found;
  });
  // 最後に届いた時刻が今になる
  expect(v.lastHeartbeat!.getTime()).toBeGreaterThanOrEqual(before.getTime() - 1000);
});

test.each([
  ['自己位置を見失った', 'LOCALIZATION_LOST'],
  ['障害物で進めない', 'BLOCKED'],
  ['超音波のセンサーで止まった', 'US_STOP'],
  ['自律走行PC からの走行の指令が途切れた', 'COMM_LOST'],
  ['周りを測るセンサーの故障', 'LIDAR_FAIL'],
  ['向きを測るセンサーの異常', 'IMU_FAIL'],
  ['車体の出力回路の異常', 'PCA_FAIL'],
  ['車体の制御装置と通信できない', 'ESP32_LOST'],
])('FLEET-003 %s で異常停止中の車両が、異常以外の状態を知らせてきたら、その状態にし、異常の原因を忘れる', async (_label, code) => {
  const id = `A003-${code}`;
  await givenVehicle({ id, status: VehicleStatus.RUNNING });
  await world.vehicles.emergency(id, { code, reason: code });
  await eventually(async () => expect((await vehicle(id))?.status).toBe(VehicleStatus.ERROR));

  await world.vehicles.telemetry(id, { status: VehicleStatus.RUNNING });
  await eventually(async () => expect((await vehicle(id))?.status).toBe(VehicleStatus.RUNNING));
  // 解除の操作が要る異常ではないので、「異常停止中のままにします」の記録は残らない
  expect(await testDb().vehicleLog.count({ where: { vehicleId: id, logLevel: LogLevel.WARN } })).toBe(0);
});

test.each([
  ['Web からの緊急停止', 'WEB_ESTOP'],
  ['原因が分からない異常', undefined],
])('FLEET-009 %s で異常停止中の車両は、異常以外の状態を知らせてきても、オペレーターが解除するまで異常停止中のままにする', async (_label, code) => {
  const id = `A009-${code ?? 'UNKNOWN'}`;
  await givenVehicle({ id });
  await givenSetting('dispatch.auto_enabled', 'ON');
  await world.vehicles.emergency(id, code ? { code, reason: code } : { reason: '原因不明' });
  await eventually(async () => expect((await vehicle(id))?.status).toBe(VehicleStatus.ERROR));
  const taskX = `X009-${code ?? 'UNKNOWN'}`;
  await givenTask({ id: taskX, title: 'タスクX', startLocation: 'Dock-A', targetLocation: 'Dock-B' });

  // 自律走行PC を再起動したなどで、待機中を続けて知らせてくる
  await world.vehicles.telemetry(id, { status: VehicleStatus.IDLE, battery: 80 });
  await world.vehicles.telemetry(id, { status: VehicleStatus.IDLE, battery: 79 });
  await eventually(async () => expect((await vehicle(id))?.batteryLevel).toBe(79));
  expect((await vehicle(id))?.status).toBe(VehicleStatus.ERROR);
  expect(await testDb().vehicleLog.findMany({ where: { vehicleId: id, logLevel: LogLevel.WARN }, select: { message: true } })).toEqual([
    { message: `車両 車両${id} は異常以外を知らせていますが、解除するまで異常停止中のままにします` },
  ]);
  // 自動割り当てで選ばれない
  expect(world.vehicles.commandsFor(id).filter((c) => c.type === 'TASK_ASSIGN')).toEqual([]);
  expect((await testDb().task.findUniqueOrThrow({ where: { id: taskX } })).status).toBe(TaskStatus.PENDING);

  // オペレーターが解除したら（FLEET-030）、そのあとの待機中の知らせはそのまま写す
  const screen = await world.openScreen(await world.api.loginAs('OPERATOR'));
  expect((await screen.emit('acknowledge_emergency', { vehicleId: id })).ok).toBe(true);
  await world.vehicles.telemetry(id, { status: VehicleStatus.IDLE, battery: 78 });
  await eventually(async () => expect((await vehicle(id))?.batteryLevel).toBe(78));
  expect((await vehicle(id))?.status).toBe(VehicleStatus.IDLE);
  expect(await testDb().vehicleLog.count({ where: { vehicleId: id, logLevel: LogLevel.WARN } })).toBe(1);
});

test('FLEET-004 車両が異常停止中だと知らせてきたら、異常停止中にする', async () => {
  const id = 'A004';
  await givenVehicle({ id, status: VehicleStatus.RUNNING });
  await world.vehicles.telemetry(id, { status: VehicleStatus.ERROR });
  await eventually(async () => expect((await vehicle(id))?.status).toBe(VehicleStatus.ERROR));
});

test('FLEET-005 通信断の車両から、状態の入っていない定期報告が届いても、通信断のままにし、電池などの値だけ写す', async () => {
  const id = 'A005';
  await givenVehicle({ id, status: VehicleStatus.OFFLINE, lastHeartbeat: longAgo(), batteryLevel: 80 });
  await world.vehicles.telemetry(id, { battery: 70 });
  await eventually(async () => expect((await vehicle(id))?.batteryLevel).toBe(70));
  expect((await vehicle(id))?.status).toBe(VehicleStatus.OFFLINE);
  expect(await logsOf(id)).not.toContainEqual({ level: LogLevel.INFO, message: LOG_BACK_ONLINE });
});

test.each(STATUS_ROWS)('FLEET-008 通信断の車両から、状態は %s だという定期報告が届いたら、その状態にして記録に残す', async (_label, status) => {
  const id = `A008-${status}`;
  await givenVehicle({ id, status: VehicleStatus.OFFLINE, lastHeartbeat: longAgo() });
  await world.vehicles.telemetry(id, { status });
  await eventually(async () => expect((await vehicle(id))?.status).toBe(status));
  await eventually(async () => expect(await logsOf(id)).toEqual([{ level: LogLevel.INFO, message: LOG_BACK_ONLINE }]));
});

test('FLEET-006 通信断以外の車両から、状態の入っていない定期報告が届いても、状態は変えない', async () => {
  const id = 'A006';
  await givenVehicle({ id, status: VehicleStatus.RUNNING, batteryLevel: 80 });
  await world.vehicles.telemetry(id, { battery: 60 });
  await eventually(async () => expect((await vehicle(id))?.batteryLevel).toBe(60));
  expect((await vehicle(id))?.status).toBe(VehicleStatus.RUNNING);
  expect(await logsOf(id)).toEqual([]);
});

test('（今の動き）定期報告の位置・地図を DB に写し、画面には追加の項目と一緒に知らせる', async () => {
  const id = 'A-telemetry';
  await givenVehicle({ id, status: VehicleStatus.IDLE });
  const operator = await world.api.loginAs('OPERATOR');
  const screen = await world.openScreen(operator);
  await world.vehicles.telemetry(id, {
    status: 'RUNNING',
    battery: 64,
    x: 1.5,
    y: -2,
    theta: 0.5,
    mapId: 'warehouse_a',
    speed: 0.2,
    locQuality: 0.9,
    piTemp: 'hot', // 数でないので流さない
    phase: 'TO_START',
    goal: null, // null は空文字にして流す（画面の前の値を消す）
    taskId: 'T1',
    esp32: true,
    paused: false,
    scan8: [1, 2, null, -1, 'x', 0.5, 0.6, 0.7],
    usFront: 0.4,
  });
  const update = await screen.waitForEvent<Record<string, unknown>>('vehicle:update', (p) => p.id === id);
  expect(update).toEqual({
    id,
    status: 'RUNNING',
    batteryLevel: 64,
    currentX: 1.5,
    currentY: -2,
    currentTheta: 0.5,
    currentMapId: 'warehouse_a',
    telemetry: {
      speed: 0.2,
      locQuality: 0.9,
      phase: 'TO_START',
      goal: '',
      taskId: 'T1',
      esp32: true,
      paused: false,
      scan8: [1, 2, null, null, null, 0.5, 0.6, 0.7],
      usFront: 0.4,
    },
  });
  const v = (await vehicle(id))!;
  expect({ status: v.status, batteryLevel: v.batteryLevel, x: v.currentX, y: v.currentY, theta: v.currentTheta, mapId: v.currentMapId }).toEqual({
    status: VehicleStatus.RUNNING,
    batteryLevel: 64,
    x: 1.5,
    y: -2,
    theta: 0.5,
    mapId: 'warehouse_a',
  });
});

test('（今の動き）状態の変わった定期報告が届くと、見回りを待たずに自動割り当てが走る', async () => {
  const id = 'A-kick';
  await givenVehicle({ id, status: VehicleStatus.OFFLINE, lastHeartbeat: longAgo() });
  await givenSetting('dispatch.auto_enabled', 'ON');
  await givenTask({ id: 'X-kick', title: 'タスクX', startLocation: 'Dock-A', targetLocation: 'Dock-B' });
  await world.vehicles.telemetry(id, { status: VehicleStatus.IDLE, battery: 80, mapId: 'demo_map' });
  await world.vehicles.waitForCommand(id, (c) => c.type === 'TASK_ASSIGN' && c.taskId === 'X-kick');
});

test('（今の動き）PC1 の定期報告で、タスクでない移動の途中と分かった車両は、自動割り当てに使わない', async () => {
  const id = 'A-moving';
  await givenVehicle({ id });
  await givenSetting('dispatch.auto_enabled', 'ON');
  const operator = await world.api.loginAs('OPERATOR');
  // 地点へ移動の途中（taskId は無く、goal がある）
  await world.vehicles.telemetry(id, { status: VehicleStatus.IDLE, battery: 80, taskId: null, goal: 'Dock-B', queued: 0 });
  const screen = await world.openScreen(operator);
  await world.vehicles.telemetry(id, { battery: 79 });
  await screen.waitForEvent<Record<string, unknown>>('vehicle:update', (p) => p.id === id && p.batteryLevel === 79);

  await givenTask({ id: 'X-moving', title: 'タスクX', startLocation: 'Dock-A', targetLocation: 'Dock-B' });
  expect((await operator.post<{ assigned: number }>('/dispatch/auto/run')).body.assigned).toBe(0);

  // 移動が終わった（goal も taskId も無く、待ち行列も空）
  await world.vehicles.telemetry(id, { battery: 78, taskId: null, goal: null, queued: 0 });
  await screen.waitForEvent<Record<string, unknown>>('vehicle:update', (p) => p.id === id && p.batteryLevel === 78);
  expect((await operator.post<{ assigned: number }>('/dispatch/auto/run')).body.assigned).toBe(1);
});

// ---- 登録済みの車両から緊急停止が届いたら、異常停止中にする ----

test('FLEET-010 車両が緊急停止を送信したら、異常停止中にする', async () => {
  const id = 'A010';
  await givenVehicle({ id, status: VehicleStatus.RUNNING });
  const operator = await world.api.loginAs('OPERATOR');
  const screen = await world.openScreen(operator);
  const message ={ code: 'BLOCKED', reason: '前方障害物で15秒停止中', source: 'mission' };
  await world.vehicles.emergency(id, message);

  await eventually(async () => expect((await vehicle(id))?.status).toBe(VehicleStatus.ERROR));
  const logs = await eventually(async () => {
    const found = await testDb().vehicleLog.findMany({ where: { vehicleId: id } });
    expect(found).toHaveLength(1);
    return found;
  });
  expect({ level: logs[0].logLevel, message: logs[0].message, details: logs[0].details }).toEqual({ level: LogLevel.ERROR, message: '緊急停止: 前方障害物で15秒停止中', details: message });
  // 画面には、状態と原因、記録を知らせる
  expect(await screen.waitForEvent('vehicle:update', (p: Record<string, unknown>) => p.id === id)).toEqual({
    id,
    status: 'ERROR',
    emergencyReason: '前方障害物で15秒停止中',
    emergencyCode: 'BLOCKED',
    emergencySource: 'mission',
  });
  expect(await screen.waitForEvent('log:new', (p: Record<string, unknown>) => p.vehicleId === id)).toEqual({
    id: logs[0].id.toString(),
    vehicleId: id,
    level: 'ERROR',
    message: '緊急停止: 前方障害物で15秒停止中',
    details: message,
    timestamp: logs[0].timestamp.toISOString(),
  });
  // 原因（障害物で進めない）を覚えている：自然に戻る原因だけなので、現在地の設定は送れる
  expect(await screen.emit('vehicle_command', { vehicleId: id, type: 'SET_POSE', x: 1, y: 2, theta: 0 })).toEqual({ ok: true });
});

test('（今の動き）理由・原因の無い緊急停止は、既定の理由で記録し、原因は空で知らせる', async () => {
  const id = 'A010-noreason';
  await givenVehicle({ id, status: VehicleStatus.RUNNING });
  const operator = await world.api.loginAs('OPERATOR');
  const screen = await world.openScreen(operator);
  await world.vehicles.emergency(id, {});
  expect(await screen.waitForEvent('vehicle:update', (p: Record<string, unknown>) => p.id === id)).toEqual({
    id,
    status: 'ERROR',
    emergencyReason: '障害物接近による緊急制動',
    emergencyCode: null,
    emergencySource: null,
  });
  await eventually(async () => expect(await logsOf(id)).toEqual([{ level: LogLevel.ERROR, message: '緊急停止: 障害物接近による緊急制動' }]));
});

test('FLEET-011 未登録の車両から緊急停止が届いても、記録しない', async () => {
  const id = 'AGV-11';
  await world.vehicles.emergency(id, { code: 'ESTOP_BUTTON', reason: '非常停止ボタン' });
  // 同じ車両から定期報告を送り、緊急停止の処理が済んだことを、車両が登録されたことで確かめる（届いた順に処理する）
  await world.vehicles.telemetry(id, { battery: 50 });
  const v = await eventually(async () => {
    const found = await vehicle(id);
    expect(found).not.toBeNull();
    return found!;
  });
  // 緊急停止は記録されず、状態は定期報告のとおり（状態の入っていない定期報告で登録したので待機中）
  expect(v.status).toBe(VehicleStatus.IDLE);
  expect(await logsOf(id)).toEqual([]);
  // 開発者向けの記録には、警告として残る
  await eventually(() => expect(world.devLog.records()).toContainEqual(expect.objectContaining({ level: 'warn', event: 'EMERGENCY_FROM_UNKNOWN_VEHICLE', vehicleId: id })));
});

// ---- 車両との接続が切れるか、定期報告が5秒届かなければ、通信断にする ----

test.each(STATUS_ROWS.slice(0, 3))('FLEET-020 %s の車両との接続が切れたら、すぐに通信断にする', async (_label, status) => {
  const id = `A020-${status}`;
  await givenVehicle({ id, status });
  const operator = await world.api.loginAs('OPERATOR');
  const screen = await world.openScreen(operator);
  await world.vehicles.publish(id, 'online', { online: false });
  await eventually(async () => expect((await vehicle(id))?.status).toBe(VehicleStatus.OFFLINE));
  await eventually(async () => expect(await logsOf(id)).toEqual([{ level: LogLevel.WARN, message: LOG_PC1_LOST }]));
  expect(await screen.waitForEvent('vehicle:update', (p: Record<string, unknown>) => p.id === id)).toEqual({ id, status: 'OFFLINE' });
});

test('（今の動き）車両がつながったという知らせ（online: true）では、何も変えない', async () => {
  const id = 'A020-online';
  await givenVehicle({ id, status: VehicleStatus.OFFLINE, lastHeartbeat: longAgo(), batteryLevel: 80 });
  await world.vehicles.publish(id, 'online', { online: true });
  // 同じ車両の定期報告（状態なし）で、知らせの処理が済んだことを確かめる。状態なしの定期報告でも、知らせでも、通信断のまま（FLEET-005）
  await world.vehicles.telemetry(id, { battery: 70 });
  await eventually(async () => expect((await vehicle(id))?.batteryLevel).toBe(70));
  expect((await vehicle(id))?.status).toBe(VehicleStatus.OFFLINE);
  expect(await logsOf(id)).toEqual([]);
});

test.each(STATUS_ROWS.slice(0, 3))('FLEET-022 %s の車両の定期報告が5秒届かなければ、通信断にする', async (_label, status) => {
  const id = `A022-${status}`;
  // 見回りは1秒ごとに走っているので、画面を先につないでから車両を置く
  const operator = await world.api.loginAs('OPERATOR');
  const screen = await world.openScreen(operator);
  await givenVehicle({ id, status, lastHeartbeat: longAgo() });
  await eventually(async () => expect((await vehicle(id))?.status).toBe(VehicleStatus.OFFLINE));
  await eventually(async () => expect(await logsOf(id)).toEqual([{ level: LogLevel.WARN, message: LOG_HEARTBEAT_LOST }]));
  expect(await screen.waitForEvent('vehicle:update', (p: Record<string, unknown>) => p.id === id)).toEqual({ id, status: 'OFFLINE' });
});

test('（今の動き）定期報告が一度も届いていない車両も、見回りで通信断にする', async () => {
  const id = 'A022-never';
  await givenVehicle({ id, status: VehicleStatus.IDLE, lastHeartbeat: null });
  await eventually(async () => expect((await vehicle(id))?.status).toBe(VehicleStatus.OFFLINE));
});

test('FLEET-021 異常停止中の車両は、定期報告が5秒届かなくても通信断にしない', async () => {
  const id = 'A021-heartbeat';
  await givenVehicle({ id, status: VehicleStatus.ERROR, lastHeartbeat: longAgo() });
  // 見回りが走ったことを、同じ条件の待機中の車両が通信断になったことで確かめる
  await givenVehicle({ id: 'A021-sentinel', status: VehicleStatus.IDLE, lastHeartbeat: longAgo() });
  await eventually(async () => expect((await vehicle('A021-sentinel'))?.status).toBe(VehicleStatus.OFFLINE));
  expect((await vehicle(id))?.status).toBe(VehicleStatus.ERROR);
  expect(await logsOf(id)).toEqual([]);
});

test('FLEET-125 異常停止中の車両との接続が切れたら、すぐに通信断にする', async () => {
  // 異常の原因と解除待ちの緊急停止を覚えたままか（つながり直したときに異常停止中へ戻せるか）は、FLEET-126 を作るときに確かめる
  const id = 'A125-online';
  await givenVehicle({ id, status: VehicleStatus.ERROR });
  await world.vehicles.publish(id, 'online', { online: false });
  await eventually(async () => {
    expect((await vehicle(id))?.status).toBe(VehicleStatus.OFFLINE);
    expect(await logsOf(id)).toEqual([{ level: LogLevel.WARN, message: LOG_PC1_LOST }]);
  });
});

test('（今の動き）通信断の車両に、接続が切れたという知らせが届いても、記録は残さない', async () => {
  const id = 'A021-offline';
  await givenVehicle({ id, status: VehicleStatus.OFFLINE, lastHeartbeat: longAgo(), batteryLevel: 80 });
  await world.vehicles.publish(id, 'online', { online: false });
  await world.vehicles.telemetry(id, { battery: 55, status: VehicleStatus.OFFLINE });
  await eventually(async () => expect((await vehicle(id))?.batteryLevel).toBe(55));
  expect(await logsOf(id)).toEqual([]);
});

// ---- 異常停止中の車両の緊急状態は、管理者・オペレーターが解除できる ----

test('FLEET-030 異常停止中の車両の緊急状態を解除すると、車両を待機中に戻す', async () => {
  const id = 'A030';
  await givenVehicle({ id, status: VehicleStatus.ERROR });
  const operator = await world.api.loginAs('OPERATOR');
  const screen = await world.openScreen(operator);

  // やりかけの移動があるか分からない（定期報告をまだ受け取っていない）ので、先に一時停止を送る
  expect(await screen.emit('acknowledge_emergency', { vehicleId: id })).toEqual({
    ok: true,
    note: '移動は一時停止のままです。周りを確認してから「▶ 再開」を押すと、続きを走ります',
  });
  await world.vehicles.waitForCommand(id, (c) => c.action === 'CLEAR_EMERGENCY');
  expect(world.vehicles.commandsFor(id)).toEqual([{ action: 'PAUSE' }, { action: 'CLEAR_EMERGENCY' }]);
  expect((await vehicle(id))?.status).toBe(VehicleStatus.IDLE);
  expect(await logsOf(id)).toEqual([{ level: LogLevel.INFO, message: `緊急状態を解除しました（移動は一時停止のまま・操作: ${operator.user!.username}）` }]);
  expect(await screen.waitForEvent('vehicle:update', (p: Record<string, unknown>) => p.id === id)).toEqual({ id, status: 'IDLE', emergencyReason: null });
});

test('FLEET-030 やりかけの移動が無いと分かっている車両の解除では、一時停止を送らずに待機中に戻す', async () => {
  const id = 'A030-nomove';
  await givenVehicle({ id, status: VehicleStatus.ERROR, batteryLevel: 80 });
  const operator = await world.api.loginAs('OPERATOR');
  // PC1 の定期報告（taskId・goal が入っている）で、やりかけの移動が無いと分かる
  await world.vehicles.telemetry(id, { battery: 70, taskId: null, goal: null, queued: 0 });
  await eventually(async () => expect((await vehicle(id))?.batteryLevel).toBe(70));
  const screen = await world.openScreen(operator);

  expect(await screen.emit('acknowledge_emergency', { vehicleId: id })).toEqual({ ok: true });
  await world.vehicles.waitForCommand(id, (c) => c.action === 'CLEAR_EMERGENCY');
  expect(world.vehicles.commandsFor(id)).toEqual([{ action: 'CLEAR_EMERGENCY' }]);
  expect((await vehicle(id))?.status).toBe(VehicleStatus.IDLE);
  expect(await logsOf(id)).toEqual([{ level: LogLevel.INFO, message: `緊急状態を解除しました（操作: ${operator.user!.username}）` }]);
});

test('FLEET-030 やりかけの移動がある車両の解除では、解除の命令の前に一時停止を送る', async () => {
  const id = 'A030-queued';
  await givenVehicle({ id, status: VehicleStatus.ERROR, batteryLevel: 80 });
  const operator = await world.api.loginAs('OPERATOR');
  await world.vehicles.telemetry(id, { battery: 70, taskId: null, goal: null, queued: 2 });
  await eventually(async () => expect((await vehicle(id))?.batteryLevel).toBe(70));
  const screen = await world.openScreen(operator);

  expect((await screen.emit('acknowledge_emergency', { vehicleId: id })).note).toBeDefined();
  await world.vehicles.waitForCommand(id, (c) => c.action === 'CLEAR_EMERGENCY');
  expect(world.vehicles.commandsFor(id)).toEqual([{ action: 'PAUSE' }, { action: 'CLEAR_EMERGENCY' }]);
  expect((await vehicle(id))?.status).toBe(VehicleStatus.IDLE);
});

test('FLEET-031 異常停止中でない車両は、解除できない', async () => {
  const id = 'A031';
  await givenVehicle({ id, status: VehicleStatus.IDLE });
  const operator = await world.api.loginAs('OPERATOR');
  const screen = await world.openScreen(operator);
  expect(await screen.emit('acknowledge_emergency', { vehicleId: id })).toEqual({ ok: false, error: 'この車両は緊急状態ではありません' });
  await world.flushCommands(operator);
  // 前のテストの命令が遅れて届くことがあるので、この車両の分だけを見る（16.1）
  expect(world.vehicles.commandsFor(id)).toEqual([]);
  expect((await vehicle(id))?.status).toBe(VehicleStatus.IDLE);
  expect(await logsOf(id)).toEqual([]);
});

test('FLEET-035 閲覧者は解除できない', async () => {
  const id = 'A035';
  await givenVehicle({ id, status: VehicleStatus.ERROR });
  const viewer = await world.api.loginAs('VIEWER');
  const screen = await world.openScreen(viewer);
  expect(await screen.emit('acknowledge_emergency', { vehicleId: id })).toEqual({ ok: false, error: '閲覧のみの権限では解除できません' });
  expect((await vehicle(id))?.status).toBe(VehicleStatus.ERROR);
});

test('FLEET-034 未登録の車両は解除できない', async () => {
  const operator = await world.api.loginAs('OPERATOR');
  const screen = await world.openScreen(operator);
  expect(await screen.emit('acknowledge_emergency', { vehicleId: 'A034' })).toEqual({ ok: false, error: '車両が見つかりません' });
});

test('（今の動き）解除で車両IDが無ければ断る', async () => {
  const operator = await world.api.loginAs('OPERATOR');
  const screen = await world.openScreen(operator);
  expect(await screen.emit('acknowledge_emergency', {})).toEqual({ ok: false, error: '車両IDが指定されていません' });
  expect(await screen.emit('acknowledge_emergency', { vehicleId: '' })).toEqual({ ok: false, error: '車両IDが指定されていません' });
});

// ---- Web から緊急停止を押したら、車両に命令を送る。車両の状態は、車両から異常が届くまで変えない ----

test('FLEET-032 Web から緊急停止を押しても、車両の状態はすぐには変えない', async () => {
  const id = 'A032';
  await givenVehicle({ id, status: VehicleStatus.RUNNING });
  const viewer = await world.api.loginAs('VIEWER');
  const screen = await world.openScreen(viewer);

  expect(await screen.emit('manual_emergency_stop', { vehicleId: id })).toEqual({ ok: true });
  expect(await world.vehicles.waitForCommand(id)).toEqual({ action: 'EMERGENCY_STOP' });
  expect(await logsOf(id)).toEqual([{ level: LogLevel.ERROR, message: `Webから緊急停止を指示しました（操作: ${viewer.user!.username}）` }]);
  expect((await vehicle(id))?.status).toBe(VehicleStatus.RUNNING);

  // 車両から異常が届いたら異常停止中になる
  await world.vehicles.emergency(id, { code: 'WEB_ESTOP', reason: 'Webからの緊急停止' });
  await eventually(async () => expect((await vehicle(id))?.status).toBe(VehicleStatus.ERROR));
});

test('FLEET-032 Web から緊急停止した車両は、解除するまで自動割り当てに使わない', async () => {
  const id = 'A032-latch';
  await givenVehicle({ id, status: VehicleStatus.IDLE });
  await givenSetting('dispatch.auto_enabled', 'ON');
  const operator = await world.api.loginAs('OPERATOR');
  const screen = await world.openScreen(operator);
  expect(await screen.emit('manual_emergency_stop', { vehicleId: id })).toEqual({ ok: true });
  await world.vehicles.waitForCommand(id, (c) => c.action === 'EMERGENCY_STOP');

  // 待機中のままだが、自動割り当てには使わない
  await givenTask({ id: 'X032-latch', title: 'タスクX', startLocation: 'Dock-A', targetLocation: 'Dock-B' });
  expect((await operator.post<{ assigned: number }>('/dispatch/auto/run')).body.assigned).toBe(0);

  // 車両から異常が届き、解除すると、自動割り当ての対象に戻る
  await world.vehicles.emergency(id, { code: 'WEB_ESTOP', reason: 'Webからの緊急停止' });
  await eventually(async () => expect((await vehicle(id))?.status).toBe(VehicleStatus.ERROR));
  expect((await screen.emit('acknowledge_emergency', { vehicleId: id })).ok).toBe(true);
  // 解除しただけでは、見回りを待たずに自動割り当ては走らない（今の動き）
  expect((await testDb().task.findUniqueOrThrow({ where: { id: 'X032-latch' } })).status).toBe(TaskStatus.PENDING);
  expect((await operator.post<{ assigned: number }>('/dispatch/auto/run')).body.assigned).toBe(1);
});

test('FLEET-032 Web から緊急停止を押したら、手動操縦中の車両は、緊急停止の命令のあとに操縦を止める', async () => {
  const id = 'A032-drive';
  await givenVehicle({ id });
  const driver = await world.api.loginAs('OPERATOR');
  const driverScreen = await world.openScreen(driver);
  expect(await driverScreen.emit('manual_drive_start', { vehicleId: id })).toEqual({ ok: true });
  expect(await driverScreen.emit('manual_drive', { vehicleId: id, linear: 0.2, angular: 0 })).toEqual({ ok: true });
  await world.vehicles.waitForCommand(id, (c) => c.action === 'MANUAL_DRIVE' && c.linear === 0.2);

  const viewer = await world.api.loginAs('VIEWER');
  const viewerScreen = await world.openScreen(viewer);
  expect(await viewerScreen.emit('manual_emergency_stop', { vehicleId: id })).toEqual({ ok: true });
  // 緊急停止の命令のあとに、速さ 0 の命令（操縦を止める）が届く。
  // 緊急停止より前の命令は見ない（手動操縦の見回りが、速さが途切れたとして速さ 0 を送ることがあるため。本物の時計）
  await eventually(async () => {
    const commands = world.vehicles.commandsFor(id);
    expect(commands.slice(commands.findIndex((c) => c.action === 'EMERGENCY_STOP'))).toEqual([
      { action: 'EMERGENCY_STOP' },
      { action: 'MANUAL_DRIVE', linear: 0, angular: 0 },
    ]);
  });
  await eventually(async () =>
    expect(await logsOf(id)).toContainEqual({ level: LogLevel.INFO, message: `手動操縦を終了しました（緊急停止・操作: ${driver.user!.username}）` }),
  );
  // 手動操縦は終わったので、続けて速さを送っても断られる
  expect((await driverScreen.emit('manual_drive', { vehicleId: id, linear: 0.2, angular: 0 })).ok).toBe(false);
});

test('FLEET-033 未登録の車両には、緊急停止を送れない', async () => {
  const operator = await world.api.loginAs('OPERATOR');
  const screen = await world.openScreen(operator);
  expect(await screen.emit('manual_emergency_stop', { vehicleId: 'A033' })).toEqual({ ok: false, error: '車両が見つかりません' });
  await world.flushCommands(operator);
  // 前のテストの命令が遅れて届くことがあるので、この車両の分だけを見る（16.1）
  expect(world.vehicles.commandsFor('A033')).toEqual([]);
});

test('（今の動き）緊急停止で車両IDが無ければ断る', async () => {
  const operator = await world.api.loginAs('OPERATOR');
  const screen = await world.openScreen(operator);
  expect(await screen.emit('manual_emergency_stop', { vehicleId: 3 })).toEqual({ ok: false, error: '車両IDが指定されていません' });
});

// ---- 車両は管理者が登録する ----

test('FLEET-040 管理者が車両を登録すると、通信断で登録される', async () => {
  const admin = await world.api.loginAs('ADMIN');
  const res = await admin.post<Record<string, unknown>>('/vehicles', { id: 'AGV-40', name: '5号機' });
  expect(res.status).toBe(201);
  expect(res.body).toMatchObject({ id: 'AGV-40', name: '5号機', status: 'OFFLINE' });
  expect((await vehicle('AGV-40'))?.status).toBe(VehicleStatus.OFFLINE);
});

test('FLEET-041 登録済みの車両 ID は、もう一度登録できない', async () => {
  await givenVehicle({ id: 'AGV-41' });
  const admin = await world.api.loginAs('ADMIN');
  const countBefore = await testDb().vehicle.count();
  const res = await admin.post('/vehicles', { id: 'AGV-41', name: '1号機' });
  expect(res).toEqual({ status: 409, body: { error: 'その車両IDはすでに登録されています' } });
  // 車両は増えず、登録済みの車両の表示名も変わらない
  expect(await testDb().vehicle.count()).toBe(countBefore);
  expect((await vehicle('AGV-41'))?.name).toBe('車両AGV-41');
});

// ---- 画面へ流すだけのもの（DB に保存しない） ----

test('（今の動き）経路と障害物の距離は、画面へ流すだけ', async () => {
  const id = 'A-sensors';
  await givenVehicle({ id });
  const operator = await world.api.loginAs('OPERATOR');
  const screen = await world.openScreen(operator);
  await world.vehicles.publish(id, 'path', { points: [[0, 0], [1, 'x'], [2, 3]], goal: { x: 2, y: 3 } });
  expect(await screen.waitForEvent('vehicle:path', (p: Record<string, unknown>) => p.id === id)).toEqual({ id, points: [{ x: 0, y: 0 }, { x: 2, y: 3 }], goal: { x: 2, y: 3 } });
  await world.vehicles.publish(id, 'path', { points: 'none' });
  expect(await screen.waitForEvent('vehicle:path', (p: Record<string, unknown>) => p.id === id && p.goal === null)).toEqual({ id, points: [], goal: null });

  await world.vehicles.publish(id, 'clearance', { scan8: [1, 2, 3, 4, 5, 6, 7, 'x'], usFront: -1 });
  expect(await screen.waitForEvent('vehicle:clearance', (p: Record<string, unknown>) => p.id === id)).toEqual({ id, scan8: [1, 2, 3, 4, 5, 6, 7, null], usFront: null });
  // 8個でないものは捨てる。次の正しいものだけが届く
  await world.vehicles.publish(id, 'clearance', { scan8: [1, 2] });
  await world.vehicles.publish(id, 'clearance', { scan8: [9, 9, 9, 9, 9, 9, 9, 9] });
  await screen.waitForEvent('vehicle:clearance', (p: Record<string, unknown>) => p.id === id && (p.scan8 as number[])[0] === 9);
  expect(screen.eventsNamed<Record<string, unknown>>('vehicle:clearance').filter((p) => p.id === id)).toHaveLength(2);
  expect(await logsOf(id)).toEqual([]);
});

test('（今の動き）地図の切り替えの結果は、重さを付けて車両の記録に残す', async () => {
  const id = 'A-map';
  await givenVehicle({ id });
  const operator = await world.api.loginAs('OPERATOR');
  const screen = await world.openScreen(operator);
  await world.vehicles.publish(id, 'map', { state: 'LOCKED', mapId: 'warehouse_a', reason: 'タスク実行中のため切り替えられません' });
  await world.vehicles.publish(id, 'map', { state: 'UNKNOWN_STATE', mapId: 'warehouse_a' }); // 知らない state は残さない
  await world.vehicles.publish(id, 'map', { state: 'CHANGED', mapId: 'warehouse_a' });
  await eventually(async () =>
    expect(await logsOf(id)).toEqual([
      { level: LogLevel.WARN, message: '地図: タスク実行中のため切り替えられません' },
      { level: LogLevel.INFO, message: '地図: 地図 warehouse_a: CHANGED' },
    ]),
  );
  const log = await screen.waitForEvent<Record<string, unknown>>('log:new', (p) => p.vehicleId === id && p.level === 'INFO');
  expect(log.details).toEqual({ kind: 'MAP', state: 'CHANGED', mapId: 'warehouse_a' });
  // 未登録の車両からの結果は残さない
  await world.vehicles.publish('AGV-60', 'map', { state: 'FAILED', mapId: 'x' });
  await world.vehicles.telemetry('AGV-60', { battery: 50 });
  await eventually(async () => expect(await vehicle('AGV-60')).not.toBeNull());
  expect(await logsOf('AGV-60')).toEqual([]);
});

test('（今の動き）壊れたメッセージは捨て、そのあとのメッセージは処理する', async () => {
  const id = 'A-broken';
  await givenVehicle({ id, batteryLevel: 80 });
  await world.vehicles.publishRaw(id, 'telemetry', '{not json');
  await world.vehicles.telemetry(id, { battery: 33 });
  await eventually(async () => expect((await vehicle(id))?.batteryLevel).toBe(33));
});

test('（今の動き）画面がつながると、今のブローカーとの接続状態を知らせる', async () => {
  const operator = await world.api.loginAs('OPERATOR');
  const screen = await world.openScreen(operator);
  expect(await screen.waitForEvent('system:status')).toEqual({ mqtt: true });
});
