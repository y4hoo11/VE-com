// 安全（緊急停止）の今の動きを外から固定するテスト。ID は付けず「（今の動き）」の名前にする。
// 緊急停止のラッチの決まり（解除するまで割り当てに選ばない・再起動しても覚えておく）は spec/safety/emergency-latch.feature の SAFETY-001〜004（@ready。まだ作っていない）。
// ここでは、仕様に書かない作り（受信の列・DB の待ち・記録からの読み直し）も含めて、今の動きを固定する。
// 緊急停止を押す・解除するシナリオ（FLEET-030〜035）は fleet-monitoring/vehicle-status.test.ts にある。
// ここでは、緊急停止の命令の中身、ラッチの覚え方（原因の分類・解除で忘れるもの・再起動したあとに記録から読み直すもの）を確かめる。
// 原因の分類（SAFETY-020）は、自動で戻る原因（LOCALIZATION_LOST・BLOCKED・US_STOP・COMM_LOST・LIDAR_FAIL・IMU_FAIL・PCA_FAIL・ESP32_LOST）だけのときに、現在地の設定と手動操縦を許すかで外から見る。
// 外の窓口（MQTT・画面の Socket.IO・DB）だけを通す（docs/architecture.md の 16.1）
//
// 書いていないもの：
//   - ブローカーにつながっていないときの返事 … テストの中でブローカーとの接続だけを切る手段が無い
//   - 本当に backend を再起動したあとの復元 … backend はファイルごとに1つなので、「backend が覚えていない車両」（MQTT で知らせず、DB に記録だけを置いた車両）で代える
import { expect, test } from 'vitest';
import { LogLevel, Prisma, VehicleStatus } from '@prisma/client';
import { eventually, givenTask, givenVehicle, lockRow, setupScenario, testDb, waitForLockWaiters, type ApiClient, type Screen } from '../../support';

const world = setupScenario();

const REFUSED_COMMAND = { ok: false, error: '異常中の車両には送れません。先に緊急状態を解除してください' };
const REFUSED_DRIVE = { ok: false, error: '異常中の車両は操縦できません。先に緊急状態を解除してください' };
const LOOKBACK_MS = 10 * 60 * 1000;
const STOP_DRIVING = { action: 'MANUAL_DRIVE', linear: 0, angular: 0 };
const isEqual = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

const vehicle = (id: string) => testDb().vehicle.findUnique({ where: { id } });
const setPose = (screen: Screen, vehicleId: string) => screen.emit('vehicle_command', { vehicleId, type: 'SET_POSE', x: 1, y: 2, theta: 0 });

async function errorBy(vehicleId: string, codes: (string | undefined)[]) {
  for (const code of codes) await world.vehicles.emergency(vehicleId, code === undefined ? { reason: '原因不明' } : { code, reason: code });
  await eventually(async () => expect(await testDb().vehicleLog.count({ where: { vehicleId, logLevel: LogLevel.ERROR } })).toBe(codes.length));
  expect((await vehicle(vehicleId))?.status).toBe(VehicleStatus.ERROR);
}

async function operatorScreen(): Promise<{ operator: ApiClient; screen: Screen }> {
  const operator = await world.api.loginAs('OPERATOR');
  return { operator, screen: await world.openScreen(operator) };
}

test('REMOTE-043 Web からの緊急停止は、車両に EMERGENCY_STOP を送り、手動操縦中ならその操縦を終わらせる', async () => {
  const id = 'S-estop-drive';
  await givenVehicle({ id });
  const driver = await world.api.loginAs('OPERATOR', '操縦する人');
  const driverScreen = await world.openScreen(driver);
  expect(await driverScreen.emit('manual_drive_start', { vehicleId: id })).toEqual({ ok: true });
  expect(await driverScreen.emit('manual_drive', { vehicleId: id, linear: 0.2, angular: 0 })).toEqual({ ok: true });
  await world.vehicles.waitForCommand(id, (c) => c.action === 'MANUAL_DRIVE' && c.linear === 0.2);

  const viewer = await world.api.loginAs('VIEWER');
  const viewerScreen = await world.openScreen(viewer);
  expect(await viewerScreen.emit('manual_emergency_stop', { vehicleId: id })).toEqual({ ok: true });

  // 緊急停止 → 手動操縦の停止（速さ 0）の順に届く。
  // 緊急停止より前には、手動操縦の見回り（0.6 秒速さが途切れたら止める。本物の時計）の止める指示（速さ 0）が入ることがあるので、それは数えない
  await eventually(async () => {
    const commands = world.vehicles.commandsFor(id);
    const estopAt = commands.findIndex((c) => c.action === 'EMERGENCY_STOP');
    expect(estopAt).toBeGreaterThan(0);
    expect(commands.slice(0, estopAt).filter((c) => !isEqual(c, STOP_DRIVING))).toEqual([{ action: 'MANUAL_DRIVE', linear: 0.2, angular: 0 }]);
    expect(commands.slice(estopAt)).toEqual([{ action: 'EMERGENCY_STOP' }, STOP_DRIVING]);
  });
  await eventually(async () => {
    const logs = await testDb().vehicleLog.findMany({ where: { vehicleId: id }, orderBy: { id: 'asc' } });
    expect(logs.map((l) => ({ level: l.logLevel, message: l.message }))).toEqual(
      expect.arrayContaining([
        { level: LogLevel.INFO, message: `手動操縦を開始しました（操作: ${driver.user!.username}）` },
        { level: LogLevel.INFO, message: `手動操縦を終了しました（緊急停止・操作: ${driver.user!.username}）` },
        { level: LogLevel.ERROR, message: `Webから緊急停止を指示しました（操作: ${viewer.user!.username}）` },
      ]),
    );
    expect(logs).toHaveLength(3);
  });
});

test('（今の動き）同じ車両の定期報告が DB で待たされていても、車両からの緊急停止はすぐラッチを立てる。経路・障害物の距離はすぐ画面に届く', async () => {
  const id = 'S-estop-db-busy';
  const taskX = 'X-estop-db-busy';
  await givenVehicle({ id });
  await givenTask({ id: taskX, title: 'タスクX', startLocation: 'Dock-A', targetLocation: 'Dock-B' });
  const operator = await world.api.loginAs('OPERATOR');
  const screen = await world.openScreen(operator);

  // テストが車両の行をロックし、定期報告の書き込みを DB で止める（DB が遅い・運行管理が車両の行をロックしている間の代わり）
  const lock = await lockRow('vehicles', id);
  await world.vehicles.telemetry(id, { battery: 70 });
  await waitForLockWaiters(/vehicles/);
  // 列で待つ定期報告（緊急停止より前の状態。緊急停止が届いたら捨てる）
  await world.vehicles.telemetry(id, { battery: 69, status: VehicleStatus.RUNNING });

  // 車両から緊急停止が届く → 定期報告を待たずにラッチが立つ
  await world.vehicles.emergency(id, { code: 'ESTOP_BUTTON', reason: '非常停止ボタン' });

  // 経路・障害物の距離は、DB を待たずに画面に届く（ロックはまだ持っている）。
  // 同じ車両から緊急停止のあとに送ったので、ブローカーは緊急停止を先に配る。障害物の距離が画面に届いていれば、緊急停止も届いてラッチが立っている
  // （emergency() の await はブローカーが受け取るまでしか待たない。ラッチが立つ前に割り当てを頼むと、割り当てが車両の行のロックで止まり、返事が来ない）
  await world.vehicles.publish(id, 'clearance', { scan8: [1, 1, 1, 1, 1, 1, 1, 1], usFront: 0.5 });
  expect(await screen.waitForEvent('vehicle:clearance', (p: Record<string, unknown>) => p.id === id)).toEqual({ id, scan8: [1, 1, 1, 1, 1, 1, 1, 1], usFront: 0.5 });
  await world.vehicles.publish(id, 'path', { points: [[0, 0]], goal: { x: 1, y: 2 } });
  expect(await screen.waitForEvent('vehicle:path', (p: Record<string, unknown>) => p.id === id)).toEqual({ id, points: [{ x: 0, y: 0 }], goal: { x: 1, y: 2 } });

  // 手動の割り当ては、緊急停止を理由に断られる（DB の車両の行には触らずに断る）
  const res = await operator.post('/tasks/assign', { taskId: taskX, vehicleId: id });
  expect(res.status).toBe(409);
  expect(res.body).toEqual({ error: 'この車両は緊急停止の解除待ちのため割り当てられません' });
  expect((await vehicle(id))?.status).toBe(VehicleStatus.IDLE); // DB にはまだ書けていない

  // ロックを放すと、異常停止中になって記録に残る（列で待っていた古い定期報告で上書きしない）
  await lock.commit();
  await eventually(async () => expect(await testDb().vehicleLog.count({ where: { vehicleId: id, logLevel: LogLevel.ERROR } })).toBe(1));
  await screen.waitForEvent('vehicle:update', (p: Record<string, unknown>) => p.id === id && p.status === VehicleStatus.ERROR);
  const after = await vehicle(id);
  expect(after).toMatchObject({ status: VehicleStatus.ERROR, batteryLevel: 70 });
  const task = await testDb().task.findUniqueOrThrow({ where: { id: taskX } });
  expect(task).toMatchObject({ status: 'PENDING', assignedVehicleId: null });
});

test.each([['LOCALIZATION_LOST'], ['BLOCKED'], ['US_STOP'], ['COMM_LOST'], ['LIDAR_FAIL'], ['IMU_FAIL'], ['PCA_FAIL'], ['ESP32_LOST']])(
  'SAFETY-020 自動で戻る原因（%s）だけの異常停止中は、解除待ちとみなさず、現在地の設定と手動操縦を許す',
  async (code) => {
    const id = `S-recoverable-${code}`;
    await givenVehicle({ id, status: VehicleStatus.RUNNING });
    await errorBy(id, [code]);
    const { screen } = await operatorScreen();
    expect(await setPose(screen, id)).toEqual({ ok: true });
    expect(await world.vehicles.waitForCommand(id, (c) => c.action === 'SET_POSE')).toEqual({ action: 'SET_POSE', x: 1, y: 2, theta: 0 });
    expect(await screen.emit('manual_drive_start', { vehicleId: id })).toEqual({ ok: true });
    // 現在地の設定と一時停止（REMOTE-077）のほかの命令は送れない
    expect(await screen.emit('vehicle_command', { vehicleId: id, type: 'RESUME' })).toEqual(REFUSED_COMMAND);
  },
);

test.each([
  ['一覧に無い原因（ESTOP_BUTTON）', ['ESTOP_BUTTON']],
  ['Web からの緊急停止（WEB_ESTOP）', ['WEB_ESTOP']],
  ['原因の無い知らせ', [undefined]],
  ['自動で戻る原因とラッチする原因が両方ある', ['LOCALIZATION_LOST', 'ESTOP_BUTTON']],
])('SAFETY-020 %s の異常停止中は、解除待ちとみなし、現在地の設定も手動操縦も断る', async (_label, codes) => {
  const id = `S-latched-${codes.join('-')}`;
  await givenVehicle({ id, status: VehicleStatus.RUNNING });
  await errorBy(id, codes);
  const { screen } = await operatorScreen();
  expect(await setPose(screen, id)).toEqual(REFUSED_COMMAND);
  expect(await screen.emit('manual_drive_start', { vehicleId: id })).toEqual(REFUSED_DRIVE);
});

// 「解除したと知らせる」ところは、画面のテスト（frontend/src/app/Shell.test.tsx）が確かめる
test('SAFETY-055 Web からの緊急停止で異常停止中の車両を解除すると、解除の命令を送り、待機中にして、解除したことを記録に残す', async () => {
  const id = 'S-clear-web';
  await givenVehicle({ id, status: VehicleStatus.IDLE });
  await errorBy(id, ['WEB_ESTOP']);
  const operator = await world.api.loginAs('OPERATOR', 'tanaka');
  const screen = await world.openScreen(operator);
  expect((await screen.emit('acknowledge_emergency', { vehicleId: id })).ok).toBe(true);
  await world.vehicles.waitForCommand(id, (c) => c.action === 'CLEAR_EMERGENCY');
  await eventually(async () => {
    expect((await vehicle(id))?.status).toBe(VehicleStatus.IDLE);
    const infos = await testDb().vehicleLog.findMany({ where: { vehicleId: id, logLevel: LogLevel.INFO } });
    expect(infos.map((l) => l.message)).toEqual([expect.stringMatching(/^緊急状態を解除しました.*操作: tanaka/)]);
  });
});

test('SAFETY-031 解除で忘れるのは Web からの緊急停止の原因だけ。自己位置を見失ったことの原因は覚えたまま', async () => {
  const id = 'S-clear-latched';
  await givenVehicle({ id, status: VehicleStatus.RUNNING });
  await errorBy(id, ['LOCALIZATION_LOST', 'WEB_ESTOP']);
  const { screen } = await operatorScreen();
  expect((await screen.emit('acknowledge_emergency', { vehicleId: id })).ok).toBe(true);
  await eventually(async () => expect((await vehicle(id))?.status).toBe(VehicleStatus.IDLE));
  // 解除の記録が書かれるのを待つ（書かれる前に消すと、消したあとに解除の記録だけが残る）
  await eventually(async () => expect(await testDb().vehicleLog.count({ where: { vehicleId: id, logLevel: LogLevel.INFO } })).toBe(1));

  // 記録を消し、運行管理システムが記録から原因を読み直せないようにする（覚えている原因だけで決めさせる）
  await testDb().vehicleLog.deleteMany({ where: { vehicleId: id } });
  // まだ自己位置を見失ったまま：車両は異常停止中を知らせ続ける
  await world.vehicles.telemetry(id, { status: VehicleStatus.ERROR });
  await eventually(async () => expect((await vehicle(id))?.status).toBe(VehicleStatus.ERROR));
  // 覚えているのは自動で戻る原因だけ（解除待ちの緊急停止はない）なので、現在地の設定を許す。
  // 原因を何も覚えていなければ、記録も無いので「原因が分からない」として断る
  expect(await setPose(screen, id)).toEqual({ ok: true });
});

test('（今の動き）異常以外を知らせたら自動で戻る原因を忘れる。そのあとの原因の分からない異常停止中は、記録から読み直す', async () => {
  const id = 'S-forget';
  await givenVehicle({ id, status: VehicleStatus.RUNNING });
  await errorBy(id, ['LIDAR_FAIL']);
  await world.vehicles.telemetry(id, { status: VehicleStatus.IDLE });
  await eventually(async () => expect((await vehicle(id))?.status).toBe(VehicleStatus.IDLE));
  // 原因を知らせずに異常停止中を知らせた。覚えている原因が無いので、記録（10分以内の異常）から読み直す → LIDAR_FAIL は自動で戻る原因なので許す
  await world.vehicles.telemetry(id, { status: VehicleStatus.ERROR });
  await eventually(async () => expect((await vehicle(id))?.status).toBe(VehicleStatus.ERROR));
  const { screen } = await operatorScreen();
  expect(await setPose(screen, id)).toEqual({ ok: true });
});

// ---- backend が覚えていない車両（再起動したあとの代わり）は、DB の記録から原因を読み直す ----

async function givenErrorLog(vehicleId: string, minutesAgo: number, details: Prisma.InputJsonObject | null, message = '緊急停止: x') {
  await testDb().vehicleLog.create({
    data: { vehicleId, logLevel: LogLevel.ERROR, message, timestamp: new Date(Date.now() - minutesAgo * 60 * 1000), ...(details ? { details } : {}) },
  });
}
async function givenReleaseLog(vehicleId: string, minutesAgo: number) {
  await testDb().vehicleLog.create({
    data: { vehicleId, logLevel: LogLevel.INFO, message: '緊急状態を解除しました（操作: だれか）', timestamp: new Date(Date.now() - minutesAgo * 60 * 1000) },
  });
}

test('（今の動き）覚えていない車両：記録にある原因が自動で戻るものだけなら許す', async () => {
  const id = 'S-restore-recoverable';
  await givenVehicle({ id, status: VehicleStatus.ERROR });
  await givenErrorLog(id, 1, { code: 'LOCALIZATION_LOST' });
  const { screen } = await operatorScreen();
  expect(await setPose(screen, id)).toEqual({ ok: true });
});

test('（今の動き）覚えていない車両：ラッチする原因の記録が、最後の解除より後にあれば断る', async () => {
  const id = 'S-restore-latched';
  await givenVehicle({ id, status: VehicleStatus.ERROR });
  await givenErrorLog(id, 3, { code: 'LOCALIZATION_LOST' });
  await givenReleaseLog(id, 2);
  await givenErrorLog(id, 1, { code: 'ESTOP_BUTTON' });
  const { screen } = await operatorScreen();
  expect(await setPose(screen, id)).toEqual(REFUSED_COMMAND);
});

test('（今の動き）覚えていない車両：最後の解除より前のラッチする原因は解除済み。自動で戻る原因は解除の前でも数える', async () => {
  const id = 'S-restore-released';
  await givenVehicle({ id, status: VehicleStatus.ERROR });
  await givenErrorLog(id, 3, { code: 'ESTOP_BUTTON' });
  await givenErrorLog(id, 3, { code: 'BLOCKED' });
  await givenReleaseLog(id, 2);
  const { screen } = await operatorScreen();
  expect(await setPose(screen, id)).toEqual({ ok: true });
});

test('（今の動き）覚えていない車両：原因の無い異常の記録（Web からの緊急停止など）は原因不明として断る', async () => {
  const id = 'S-restore-unknown';
  await givenVehicle({ id, status: VehicleStatus.ERROR });
  await givenErrorLog(id, 1, { code: 'LOCALIZATION_LOST' });
  await givenErrorLog(id, 1, null, 'Webから緊急停止を指示しました（操作: だれか）');
  const { screen } = await operatorScreen();
  expect(await setPose(screen, id)).toEqual(REFUSED_COMMAND);
});

test('REMOTE-054 覚えていない車両で、直近10分の記録に異常が無く原因が分からないなら、現在地の設定も手動操縦も断る（10分より古い記録は使わない）', async () => {
  const id = 'S-restore-old';
  await givenVehicle({ id, status: VehicleStatus.ERROR });
  await givenErrorLog(id, LOOKBACK_MS / 60000 + 1, { code: 'LOCALIZATION_LOST' });
  const { screen } = await operatorScreen();
  expect(await setPose(screen, id)).toEqual(REFUSED_COMMAND);
  expect(await screen.emit('manual_drive_start', { vehicleId: id })).toEqual(REFUSED_DRIVE);
});

test('（今の動き）記録から読み直した原因は覚えておく（そのあと記録が消えても、覚えた原因で決める）', async () => {
  const id = 'S-restore-cached';
  await givenVehicle({ id, status: VehicleStatus.ERROR });
  await givenErrorLog(id, 1, { code: 'COMM_LOST' });
  const { screen } = await operatorScreen();
  expect(await setPose(screen, id)).toEqual({ ok: true });
  await testDb().vehicleLog.deleteMany({ where: { vehicleId: id } });
  expect(await setPose(screen, id)).toEqual({ ok: true });
});
