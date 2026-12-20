// 単発の命令の続き（vehicle-command.test.ts に入れていないシナリオ）を外から確かめるテスト。
// 地点へ移動の行き先（REMOTE-050・051）、タスクではない移動の途中の知らせ（REMOTE-055）、
// 自己位置を見失っただけの異常停止中に送れる操作（REMOTE-006・024）と断る操作（REMOTE-054）。
// シナリオは spec/remote-operation/vehicle-commands.feature（REMOTE-024 は manual-drive.feature）。シナリオに無い今の動きは「（今の動き）」の名前にする。
//
// 書いていないもの：
//   - REMOTE-054 の原因が2つの例で、Web からの緊急停止の代わりに別のラッチする原因を混ぜたとき … シナリオの例は Web からの緊急停止だけ。
//     自己位置を見失ったことと非常停止ボタンが重なる例は、safety/emergency.test.ts の SAFETY-020 のテストで確かめている
// 外の窓口（画面の Socket.IO・MQTT・DB）だけを通す（docs/architecture.md の 16.1）
import { expect, test } from 'vitest';
import { LogLevel, VehicleStatus } from '@prisma/client';
import { eventually, givenVehicle, setupScenario, testDb } from '../../support';

const world = setupScenario();

const REFUSED_IN_EMERGENCY = { ok: false, error: '異常中の車両には送れません。先に緊急状態を解除してください' };

// 運行管理システムから緊急停止をかける（車両からの異常停止中の知らせは、まだ届いていない）
async function webEstop(vehicleId: string) {
  const other = await world.openScreen(await world.api.loginAs('OPERATOR', '止める人'));
  expect(await other.emit('manual_emergency_stop', { vehicleId })).toEqual({ ok: true });
  await world.vehicles.waitForCommand(vehicleId, (c) => c.action === 'EMERGENCY_STOP');
}

test.each([
  ['REMOTE-050', '地点名を付けず、座標 x 3.0・y 4.5', { x: 3.0, y: 4.5 }, { type: 'GOTO', x: 3, y: 4.5 }, '(3.00, 4.50) へ移動'],
  ['REMOTE-051', '地点名「 Dock-B 」（前後に空白あり）と座標 x 3.0・y 4.5', { target: ' Dock-B ', x: 3.0, y: 4.5 }, { type: 'GOTO', target: 'Dock-B' }, 'Dock-B へ移動'],
] as const)('%s %s を付けた地点へ移動は、その行き先で送り、記録に残す', async (scenario, _label, extra, command, desc) => {
  const id = `C-goto-${scenario}`;
  await givenVehicle({ id });
  const operator = await world.api.loginAs('OPERATOR');
  const screen = await world.openScreen(operator);
  expect(await screen.emit('vehicle_command', { vehicleId: id, type: 'GOTO', ...extra })).toEqual({ ok: true });
  expect(await world.vehicles.waitForCommand(id)).toEqual(command);
  await eventually(async () => {
    const logs = await testDb().vehicleLog.findMany({ where: { vehicleId: id } });
    expect(logs.map((l) => ({ level: l.logLevel, message: l.message }))).toEqual([
      { level: LogLevel.INFO, message: `${desc}を指示しました（操作: ${operator.user!.username}）` },
    ]);
  });
});

test('REMOTE-055 タスクではない移動の途中の知らせが届いても、車両の記録に残さない', async () => {
  const id = 'C-move-in-progress';
  await givenVehicle({ id });
  const operator = await world.api.loginAs('OPERATOR');
  const screen = await world.openScreen(operator);
  expect(await screen.emit('vehicle_command', { vehicleId: id, type: 'GOTO', target: 'Dock-B' })).toEqual({ ok: true });
  await world.vehicles.waitForCommand(id);
  const sent = `Dock-B へ移動を指示しました（操作: ${operator.user!.username}）`;
  await eventually(async () => expect((await testDb().vehicleLog.findMany({ where: { vehicleId: id } })).map((l) => l.message)).toEqual([sent]));

  await world.vehicles.publish(id, 'task', { taskId: null, command: 'GOTO', goal: 'Dock-B', status: 'IN_PROGRESS' });
  // 車両からの知らせは車両ごとに届いた順に扱うので、あとから送った完了の知らせが記録に残れば、途中の知らせはもう扱い終えている
  await world.vehicles.publish(id, 'task', { taskId: null, command: 'GOTO', goal: 'Dock-B', status: 'COMPLETED' });
  await eventually(async () => {
    const logs = await testDb().vehicleLog.findMany({ where: { vehicleId: id }, orderBy: { id: 'asc' } });
    expect(logs.map((l) => l.message)).toEqual([sent, '地点へ移動（Dock-B）が完了しました']);
  });
});

// 自己位置を見失った（原因がなくなれば車両が自分で戻る異常）の知らせを車両から流し、異常停止中にする
async function lostLocalization(vehicleId: string) {
  await world.vehicles.emergency(vehicleId, { code: 'LOCALIZATION_LOST', reason: '自己位置を見失いました' });
  await eventually(async () => expect((await testDb().vehicle.findUnique({ where: { id: vehicleId } }))?.status).toBe(VehicleStatus.ERROR));
}

test('REMOTE-006 自己位置を見失っただけで異常停止中の車両には、現在地の設定を送り、記録に残す', async () => {
  const id = 'C-pose-lost';
  await givenVehicle({ id, status: VehicleStatus.RUNNING });
  await lostLocalization(id);
  const operator = await world.api.loginAs('OPERATOR');
  const screen = await world.openScreen(operator);

  expect(await screen.emit('vehicle_command', { vehicleId: id, type: 'SET_POSE', x: 1.0, y: 2.0, theta: 0 })).toEqual({ ok: true });
  expect(await world.vehicles.waitForCommand(id, (c) => c.action === 'SET_POSE')).toEqual({ action: 'SET_POSE', x: 1, y: 2, theta: 0 });
  await eventually(async () => {
    const logs = await testDb().vehicleLog.findMany({ where: { vehicleId: id, logLevel: LogLevel.INFO } });
    expect(logs.map((l) => l.message)).toEqual([`現在地を設定（x 1.00 / y 2.00 / 向き 0°）を指示しました（操作: ${operator.user!.username}）`]);
  });
});

test('REMOTE-054 異常停止中の原因が、自己位置を見失ったことと Web から緊急停止をかけたことの2つなら、現在地の設定も断り、何も送らない', async () => {
  const id = 'C-pose-lost-web';
  await givenVehicle({ id, status: VehicleStatus.RUNNING });
  await lostLocalization(id);
  await webEstop(id);
  await world.vehicles.emergency(id, { code: 'WEB_ESTOP', reason: 'Web から緊急停止されました' });
  // 異常の記録：自己位置を見失った・Web から緊急停止を指示した・車両からの Web の緊急停止の知らせ
  await eventually(async () => expect(await testDb().vehicleLog.count({ where: { vehicleId: id, logLevel: LogLevel.ERROR } })).toBe(3));

  const screen = await world.openScreen(await world.api.loginAs('OPERATOR'));
  expect(await screen.emit('vehicle_command', { vehicleId: id, type: 'SET_POSE', x: 1.0, y: 2.0, theta: 0 })).toEqual(REFUSED_IN_EMERGENCY);
  await world.flushCommands(await world.api.loginAs('OPERATOR', '印を送る人'));
  expect(world.vehicles.commandsFor(id).filter((c) => c.action === 'SET_POSE')).toEqual([]);
});

test('REMOTE-054 異常停止中の原因が分からない（再起動したあとで、直近 10 分の記録に異常が残っていない）なら、現在地の設定も断り、何も送らない', async () => {
  // 運行管理システムが一度も知らせを受けていない車両で、再起動したあとの代わりにする。異常の記録は 11 分前のものだけ
  const id = 'C-pose-unknown';
  await givenVehicle({ id, status: VehicleStatus.ERROR });
  await testDb().vehicleLog.create({
    data: { vehicleId: id, logLevel: LogLevel.ERROR, message: '緊急停止: LOCALIZATION_LOST', details: { code: 'LOCALIZATION_LOST' }, timestamp: new Date(Date.now() - 11 * 60 * 1000) },
  });

  const screen = await world.openScreen(await world.api.loginAs('OPERATOR'));
  expect(await screen.emit('vehicle_command', { vehicleId: id, type: 'SET_POSE', x: 1.0, y: 2.0, theta: 0 })).toEqual(REFUSED_IN_EMERGENCY);
  await world.flushCommands(await world.api.loginAs('OPERATOR', '印を送る人'));
  expect(world.vehicles.commandsFor(id)).toEqual([]);
});

test('REMOTE-024 自己位置を見失っただけで異常停止中の車両なら、手動操縦を始めさせ、記録に残す', async () => {
  const id = 'C-drive-lost';
  await givenVehicle({ id, status: VehicleStatus.RUNNING });
  await lostLocalization(id);
  const operator = await world.api.loginAs('OPERATOR');
  const name = operator.user!.username;
  const screen = await world.openScreen(operator);

  expect(await screen.emit('manual_drive_start', { vehicleId: id })).toEqual({ ok: true });
  await eventually(async () => {
    const logs = await testDb().vehicleLog.findMany({ where: { vehicleId: id, logLevel: LogLevel.INFO } });
    expect(logs.map((l) => l.message)).toEqual([`手動操縦を開始しました（操作: ${name}）`]);
  });
  // 操縦している端末は、始めた人の端末（ほかの人は始められず、始めた人の端末からは速さを送れる）
  const other = await world.openScreen(await world.api.loginAs('OPERATOR', 'ほかの人'));
  expect(await other.emit('manual_drive_start', { vehicleId: id })).toEqual({ ok: false, error: `${name} さんが操縦中です` });
  expect(await screen.emit('manual_drive', { vehicleId: id, linear: 0.1, angular: 0 })).toEqual({ ok: true });
  await world.vehicles.waitForCommand(id, (c) => c.action === 'MANUAL_DRIVE' && c.linear === 0.1);
});

test('（今の動き）待機中の車両にも、積み降ろし完了を送り、記録に残す', async () => {
  const id = 'C-confirm-idle';
  await givenVehicle({ id });
  const operator = await world.api.loginAs('OPERATOR');
  const screen = await world.openScreen(operator);
  expect(await screen.emit('vehicle_command', { vehicleId: id, type: 'CONFIRM' })).toEqual({ ok: true });
  expect(await world.vehicles.waitForCommand(id)).toEqual({ action: 'CONFIRM' });
  await eventually(async () => {
    const logs = await testDb().vehicleLog.findMany({ where: { vehicleId: id } });
    expect(logs.map((l) => l.message)).toEqual([`積み降ろし完了を指示しました（操作: ${operator.user!.username}）`]);
  });
});

test('（今の動き）手動操縦中の車両にも、積み降ろし完了と再開を送る', async () => {
  const id = 'C-confirm-driving';
  await givenVehicle({ id });
  const screen = await world.openScreen(await world.api.loginAs('OPERATOR'));
  expect(await screen.emit('manual_drive_start', { vehicleId: id })).toEqual({ ok: true });
  expect(await screen.emit('vehicle_command', { vehicleId: id, type: 'CONFIRM' })).toEqual({ ok: true });
  expect(await screen.emit('vehicle_command', { vehicleId: id, type: 'RESUME' })).toEqual({ ok: true });
  await world.vehicles.waitForCommand(id, (c) => c.action === 'CONFIRM');
  await world.vehicles.waitForCommand(id, (c) => c.action === 'RESUME');
});

test('（今の動き）座標で送る地点へ移動は、座標をそのまま送り、記録では小数 2 桁にする', async () => {
  const id = 'C-goto-xy-raw';
  await givenVehicle({ id });
  const operator = await world.api.loginAs('OPERATOR');
  const screen = await world.openScreen(operator);
  expect(await screen.emit('vehicle_command', { vehicleId: id, type: 'GOTO', x: 1.234, y: -2 })).toEqual({ ok: true });
  expect(await world.vehicles.waitForCommand(id)).toEqual({ type: 'GOTO', x: 1.234, y: -2 });
  await eventually(async () => {
    const logs = await testDb().vehicleLog.findMany({ where: { vehicleId: id } });
    expect(logs.map((l) => l.message)).toEqual([`(1.23, -2.00) へ移動を指示しました（操作: ${operator.user!.username}）`]);
  });
});
