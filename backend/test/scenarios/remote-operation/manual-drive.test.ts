// 手動操縦（遠隔操作）を外から確かめるテスト（spec/remote-operation/manual-drive.feature）。シナリオの無い動きは、ID を付けず「（今の動き）」の名前にする。
// 外の窓口（画面の Socket.IO・MQTT・HTTP の API・DB）だけを通す（docs/architecture.md の 16.1）
//
// 書いていないもの（本当に時間を待つもの）：
//   - 動いている最中に画面から 0.6 秒届かなければ車両を止める（操縦は続く）
//   - 3分間なにも操作がなければ操縦を終わりにする
//   どちらも見回り（0.2 秒ごと）と本物の時計で決まるので、層に分けたあとに application の単体テスト（偽の時計）で確かめる
import { expect, test } from 'vitest';
import { LogLevel, TaskStatus, VehicleStatus } from '@prisma/client';
import { eventually, givenSetting, givenTask, givenVehicle, setupScenario, testDb } from '../../support';

const world = setupScenario();

const logsOf = async (id: string) =>
  (await testDb().vehicleLog.findMany({ where: { vehicleId: id }, orderBy: { id: 'asc' } })).map((l) => ({ level: l.logLevel, message: l.message }));

const started = (name: string) => ({ level: LogLevel.INFO, message: `手動操縦を開始しました（操作: ${name}）` });
const busy = (name: string) => ({ ok: false, error: `${name} さんが操縦中です` });
const STOP = { action: 'MANUAL_DRIVE', linear: 0, angular: 0 };

test('REMOTE-020 待機中の車両の手動操縦を始めたら、その端末だけに操縦させ、開始を記録して全員に知らせる。車両には何も送らない', async () => {
  const id = 'R-start';
  await givenVehicle({ id });
  const tanaka = await world.api.loginAs('OPERATOR', 'tanaka');
  const suzuki = await world.api.loginAs('OPERATOR', 'suzuki');
  const tanakaScreen = await world.openScreen(tanaka);
  const suzukiScreen = await world.openScreen(suzuki);

  expect(await tanakaScreen.emit('manual_drive_start', { vehicleId: id })).toEqual({ ok: true });

  await eventually(async () => expect(await logsOf(id)).toEqual([started('tanaka')]));
  const isStartLog = (p: { vehicleId: string; message: string }) => p.vehicleId === id && p.message === '手動操縦を開始しました（操作: tanaka）';
  await tanakaScreen.waitForEvent('log:new', isStartLog);
  await suzukiScreen.waitForEvent('log:new', isStartLog);
  // 操縦している端末は「tanaka」の端末（ほかの端末からは始められない）
  expect(await suzukiScreen.emit('manual_drive_start', { vehicleId: id })).toEqual(busy('tanaka'));
  await world.flushCommands(tanaka);
  expect(world.vehicles.commandsFor(id)).toEqual([]);
});

test('REMOTE-069 同じ端末からもう一度手動操縦を始めたら、受け付けるが、記録は増やさない', async () => {
  const id = 'R-start-twice';
  await givenVehicle({ id });
  const tanaka = await world.api.loginAs('OPERATOR', 'tanaka');
  const screen = await world.openScreen(tanaka);
  expect(await screen.emit('manual_drive_start', { vehicleId: id })).toEqual({ ok: true });

  expect(await screen.emit('manual_drive_start', { vehicleId: id })).toEqual({ ok: true });
  await world.flushCommands(tanaka);
  await eventually(async () => expect(await logsOf(id)).toEqual([started('tanaka')]));
});

test.each([
  [0.5, 2.0, 0.3, 1.0],
  [-0.5, -2.0, -0.3, -1.0],
  [0.123, 0.456, 0.12, 0.46],
  [0.2, 0, 0.2, 0],
])('REMOTE-030 手動操縦の速さを上限で抑え、小数2桁に丸めて送る（前へ %s → %s m/s・回転 %s → %s rad/s）', async (linear, angular, sentLinear, sentAngular) => {
  const id = `R-speed-${linear}-${angular}`;
  await givenVehicle({ id });
  const tanaka = await world.api.loginAs('OPERATOR', 'tanaka');
  const screen = await world.openScreen(tanaka);
  expect(await screen.emit('manual_drive_start', { vehicleId: id })).toEqual({ ok: true });

  expect(await screen.emit('manual_drive', { vehicleId: id, linear, angular })).toEqual({ ok: true });
  expect(await world.vehicles.waitForCommand(id)).toEqual({ action: 'MANUAL_DRIVE', linear: sentLinear, angular: sentAngular });
  await world.flushCommands(tanaka);
  await eventually(async () => expect(await logsOf(id)).toEqual([started('tanaka')]));
});

test('REMOTE-063 操縦が終わっている車両に、操縦をやめていない端末から速さの指示が届いたら、操縦をもう一度始めて記録し、速さを送る', async () => {
  // 操作がなくて操縦が終わる（3分）のを、ここでは待たない。終わったあとの、だれも操縦していない状態から始める。
  // 操作がなくて終わったあとに始め直すことは、application の単体テスト（remoteOperation.test.ts の REMOTE-063）が偽の時計で確かめる
  const id = 'R-implicit';
  await givenVehicle({ id });
  const tanaka = await world.api.loginAs('OPERATOR', 'tanaka');
  const screen = await world.openScreen(tanaka);
  expect(await screen.emit('manual_drive', { vehicleId: id, linear: 0.2, angular: 0 })).toEqual({ ok: true });
  expect(await world.vehicles.waitForCommand(id)).toEqual({ action: 'MANUAL_DRIVE', linear: 0.2, angular: 0 });
  await eventually(async () => expect(await logsOf(id)).toEqual([started('tanaka')]));
  // 操縦している端末は「tanaka」の端末
  const other = await world.openScreen(await world.api.loginAs('OPERATOR', 'suzuki'));
  expect(await other.emit('manual_drive_start', { vehicleId: id })).toEqual(busy('tanaka'));
});

test('REMOTE-021 ほかの人が操縦中の車両の手動操縦を始めようとしたら、「tanaka さんが操縦中です」と断る（tanaka の操縦は続き、記録は増えない）', async () => {
  const id = 'R-occupied';
  await givenVehicle({ id });
  const tanaka = await world.api.loginAs('OPERATOR', 'tanaka');
  const tanakaScreen = await world.openScreen(tanaka);
  const suzukiScreen = await world.openScreen(await world.api.loginAs('OPERATOR', 'suzuki'));
  expect(await tanakaScreen.emit('manual_drive_start', { vehicleId: id })).toEqual({ ok: true });

  expect(await suzukiScreen.emit('manual_drive_start', { vehicleId: id })).toEqual(busy('tanaka'));
  // 「tanaka」の操縦は続く（tanaka の速さは送られる）
  expect(await tanakaScreen.emit('manual_drive', { vehicleId: id, linear: 0.1, angular: 0 })).toEqual({ ok: true });
  expect(await world.vehicles.waitForCommand(id)).toEqual({ action: 'MANUAL_DRIVE', linear: 0.1, angular: 0 });
  await world.flushCommands(tanaka);
  await eventually(async () => expect(await logsOf(id)).toEqual([started('tanaka')]));
});

test.each([
  ['前へ 0.2 m/s の速さの指示', 'manual_drive', { linear: 0.2, angular: 0 }, busy('tanaka')],
  ['止まる指示（前へ 0 m/s・回転 0 rad/s）', 'manual_drive', { linear: 0, angular: 0 }, busy('tanaka')],
  ['操縦をやめる', 'manual_drive_end', {}, { ok: true }],
] as const)('REMOTE-060 ほかの端末からの「%s」は、車両に何も送らず、tanaka の操縦は続く', async (_label, event, extra, ack) => {
  const id = `R-other-${event}-${Object.values(extra).join('')}`;
  await givenVehicle({ id });
  const tanaka = await world.api.loginAs('OPERATOR', 'tanaka');
  const tanakaScreen = await world.openScreen(tanaka);
  const suzukiScreen = await world.openScreen(await world.api.loginAs('OPERATOR', 'suzuki'));
  expect(await tanakaScreen.emit('manual_drive_start', { vehicleId: id })).toEqual({ ok: true });

  expect(await suzukiScreen.emit(event, { vehicleId: id, ...extra })).toEqual(ack);
  await world.flushCommands(tanaka);
  expect(world.vehicles.commandsFor(id)).toEqual([]);
  // 「tanaka」の操縦は続く（ほかの端末からは、まだ始められない。操縦を終えた記録も無い）
  expect(await suzukiScreen.emit('manual_drive_start', { vehicleId: id })).toEqual(busy('tanaka'));
  await eventually(async () => expect(await logsOf(id)).toEqual([started('tanaka')]));
});

test('REMOTE-059 同じ人でも別の端末から手動操縦を始めようとしたら断る（1つ目の端末の操縦は続く）', async () => {
  const id = 'R-socket';
  await givenVehicle({ id });
  const tanaka = await world.api.loginAs('OPERATOR', 'tanaka');
  const a = await world.openScreen(tanaka);
  const b = await world.openScreen(tanaka);
  expect(await a.emit('manual_drive_start', { vehicleId: id })).toEqual({ ok: true });

  expect(await b.emit('manual_drive_start', { vehicleId: id })).toEqual(busy('tanaka'));
  // 1つ目の端末の操縦は続く（1つ目の端末の速さは送られる）
  expect(await a.emit('manual_drive', { vehicleId: id, linear: 0.1, angular: 0 })).toEqual({ ok: true });
  expect(await world.vehicles.waitForCommand(id)).toEqual({ action: 'MANUAL_DRIVE', linear: 0.1, angular: 0 });
});

test('（今の動き）手動操縦中の利用者は、別の端末からログインできない', async () => {
  const id = 'R-login';
  await givenVehicle({ id });
  const operator = await world.api.loginAs('OPERATOR', 'ログインする人');
  const screen = await world.openScreen(operator);
  expect(await screen.emit('manual_drive_start', { vehicleId: id })).toEqual({ ok: true });
  await expect(world.api.loginAs('OPERATOR', 'ログインする人')).rejects.toThrow(/409/);
  expect(await screen.emit('manual_drive_end', { vehicleId: id })).toEqual({ ok: true });
  await world.api.loginAs('OPERATOR', 'ログインする人');
});

test('（今の動き）画面の接続が切れたら、その画面で操縦していた車両を止めて、操縦を終わりにする', async () => {
  const id = 'R-disconnect';
  await givenVehicle({ id });
  const operator = await world.api.loginAs('OPERATOR');
  const screen = await world.openScreen(operator);
  expect(await screen.emit('manual_drive_start', { vehicleId: id })).toEqual({ ok: true });
  screen.close();
  expect(await world.vehicles.waitForCommand(id)).toEqual({ action: 'MANUAL_DRIVE', linear: 0, angular: 0 });
  await eventually(async () =>
    expect((await logsOf(id))[1]).toEqual({ level: LogLevel.INFO, message: `手動操縦を終了しました（画面の接続が切れた・操作: ${operator.user!.username}）` }),
  );
  // 別の画面から始められる
  const other = await world.openScreen(operator);
  expect(await other.emit('manual_drive_start', { vehicleId: id })).toEqual({ ok: true });
});

test('REMOTE-045 操縦する人が操縦をやめたら、車両を止め、終了を記録し、見回りを待たずに自動割り当てをやり直す', async () => {
  const id = 'R-kick';
  await givenVehicle({ id });
  await givenSetting('dispatch.auto_enabled', 'ON');
  const tanaka = await world.api.loginAs('OPERATOR', 'tanaka');
  const screen = await world.openScreen(tanaka);
  expect(await screen.emit('manual_drive_start', { vehicleId: id })).toEqual({ ok: true });
  await givenTask({ id: 'X-R-kick', title: 'タスクX', startLocation: 'Dock-A', targetLocation: 'Dock-B' });
  // 手動操縦中の車両には割り当てない（DISPATCH-051）
  expect((await tanaka.post<{ assigned: number }>('/dispatch/auto/run')).body.assigned).toBe(0);

  expect(await screen.emit('manual_drive_end', { vehicleId: id })).toEqual({ ok: true });
  // タスクXが割り当てられた＝手動操縦中でなくなり、自動割り当てが走った（見回りを待たない）
  await world.vehicles.waitForCommand(id, (c) => c.type === 'TASK_ASSIGN' && c.taskId === 'X-R-kick');
  expect(world.vehicles.commandsFor(id)[0]).toEqual(STOP);
  await eventually(async () =>
    // 割り当ての記録も残るので、手動操縦の記録だけを見る
    expect((await logsOf(id)).filter((l) => l.message.startsWith('手動操縦'))).toEqual([started('tanaka'), { level: LogLevel.INFO, message: '手動操縦を終了しました（操作: tanaka）' }]),
  );
});

test('REMOTE-023 閲覧者が手動操縦を始めようとしたら、「閲覧のみの権限では操縦できません」と断り、何も送らない', async () => {
  const id = 'R-viewer';
  await givenVehicle({ id });
  const yamada = await world.api.loginAs('VIEWER', 'yamada');
  const screen = await world.openScreen(yamada);
  expect(await screen.emit('manual_drive_start', { vehicleId: id })).toEqual({ ok: false, error: '閲覧のみの権限では操縦できません' });
  await world.flushCommands(await world.api.loginAs('OPERATOR', 'tanaka'));
  expect(world.vehicles.commandsFor(id)).toEqual([]);
  // 画面に示す文は、端末の側のテスト（frontend の manualDriveRejection.test.tsx）が確かめる
});

test('（今の動き）車両IDが無ければ、操縦を始められない', async () => {
  const screen = await world.openScreen(await world.api.loginAs('OPERATOR'));
  expect(await screen.emit('manual_drive_start', {})).toEqual({ ok: false, error: '車両IDが指定されていません' });
});

test.each([
  ['異常停止中（原因は、Web から緊急停止をかけたこと）', 'emergency'],
  ['通信断', 'offline'],
] as const)('REMOTE-044 車両が%sでも、止まる指示は断らずに送る', async (_label, how) => {
  // 「tanaka の操縦は続く」は確かめない。異常停止中の行は、Web から緊急停止をかけた時点で操縦が終わる（REMOTE-043）。
  // 通信断の行も、通信断になった時点で操縦を終えるようになる（REMOTE-064）。どちらも「操縦は続く」と食い違うので、シナリオは @ready のまま
  const id = `R-stop-${how}`;
  await givenVehicle({ id });
  const tanaka = await world.api.loginAs('OPERATOR', 'tanaka');
  const screen = await world.openScreen(tanaka);
  const suzukiScreen = await world.openScreen(await world.api.loginAs('OPERATOR', 'suzuki'));
  expect(await screen.emit('manual_drive_start', { vehicleId: id })).toEqual({ ok: true });
  if (how === 'emergency') {
    expect(await suzukiScreen.emit('manual_emergency_stop', { vehicleId: id })).toEqual({ ok: true });
    await world.vehicles.emergency(id, { code: 'WEB_ESTOP', reason: 'Web から緊急停止されました' });
    await eventually(async () => expect((await testDb().vehicle.findUnique({ where: { id } }))?.status).toBe(VehicleStatus.ERROR));
  } else {
    await testDb().vehicle.update({ where: { id }, data: { status: VehicleStatus.OFFLINE } });
  }
  await world.flushCommands(tanaka);
  const stopsBefore = world.vehicles.commandsFor(id).filter((c) => c.action === 'MANUAL_DRIVE').length;

  expect(await screen.emit('manual_drive', { vehicleId: id, linear: 0, angular: 0 })).toEqual({ ok: true });
  await world.flushCommands(tanaka);
  const stops = world.vehicles.commandsFor(id).filter((c) => c.action === 'MANUAL_DRIVE');
  // 運行管理システムが通信断で操縦を終えるときの止まる指示（REMOTE-064）が、遅れて混じることがある。止まる指示だけが1つ以上届けばよい
  const sent = stops.slice(stopsBefore);
  expect(sent.length).toBeGreaterThanOrEqual(1);
  expect(sent.every((c) => c.linear === 0 && c.angular === 0)).toBe(true);
});

test.each([
  ['未登録', 'none', null, '車両が見つかりません'],
  ['通信断', 'offline', null, 'オフラインの車両は操縦できません'],
  ['異常停止中（原因は、Web から緊急停止をかけたこと。まだ解除していない）', 'emergency', null, '異常中の車両は操縦できません。先に緊急状態を解除してください'],
  ['作業中で、タスクXが割り当て済み', 'running', TaskStatus.ASSIGNED, 'タスクを実行中の車両は操縦できません。先にタスクを中止してください'],
  ['作業中で、タスクXが実行中', 'running', TaskStatus.IN_PROGRESS, 'タスクを実行中の車両は操縦できません。先にタスクを中止してください'],
] as const)('REMOTE-022 %s の車両は、手動操縦を断り、何も送らず、記録も増やさない', async (_label, how, taskStatus, error) => {
  const id = `R-state-${how}-${taskStatus ?? ''}`;
  const tanaka = await world.api.loginAs('OPERATOR', 'tanaka');
  if (how === 'offline') await givenVehicle({ id, status: VehicleStatus.OFFLINE });
  if (how === 'running') await givenVehicle({ id, status: VehicleStatus.RUNNING });
  if (taskStatus) await givenTask({ id: `X-${id}`, title: 'タスクX', status: taskStatus, assignedVehicleId: id });
  if (how === 'emergency') {
    await givenVehicle({ id });
    const suzukiScreen = await world.openScreen(await world.api.loginAs('OPERATOR', 'suzuki'));
    expect(await suzukiScreen.emit('manual_emergency_stop', { vehicleId: id })).toEqual({ ok: true });
    await world.vehicles.emergency(id, { code: 'WEB_ESTOP', reason: 'Web から緊急停止されました' });
    await eventually(async () => expect((await testDb().vehicle.findUnique({ where: { id } }))?.status).toBe(VehicleStatus.ERROR));
  }
  await world.flushCommands(tanaka);
  const commandsBefore = world.vehicles.commandsFor(id);
  const logsBefore = await logsOf(id);
  const screen = await world.openScreen(tanaka);

  expect(await screen.emit('manual_drive_start', { vehicleId: id })).toEqual({ ok: false, error });
  await world.flushCommands(tanaka);
  expect(world.vehicles.commandsFor(id)).toEqual(commandsBefore);
  await eventually(async () => expect(await logsOf(id)).toEqual(logsBefore));
});

test('（今の動き）操縦の途中で操縦できない状態になったら、速さを送らずに操縦を終わりにする', async () => {
  const id = 'R-became-offline';
  await givenVehicle({ id });
  const operator = await world.api.loginAs('OPERATOR');
  const screen = await world.openScreen(operator);
  expect(await screen.emit('manual_drive_start', { vehicleId: id })).toEqual({ ok: true });
  await testDb().vehicle.update({ where: { id }, data: { status: VehicleStatus.OFFLINE } });
  expect(await screen.emit('manual_drive', { vehicleId: id, linear: 0.1, angular: 0 })).toEqual({ ok: false, error: 'オフラインの車両は操縦できません' });
  expect(await world.vehicles.waitForCommand(id)).toEqual({ action: 'MANUAL_DRIVE', linear: 0, angular: 0 });
  await eventually(async () =>
    expect((await logsOf(id))[1]).toEqual({ level: LogLevel.INFO, message: `手動操縦を終了しました（オフラインの車両は操縦できません・操作: ${operator.user!.username}）` }),
  );
});

test('（今の動き）速さの形が正しくなければ断る', async () => {
  const id = 'R-speed';
  await givenVehicle({ id });
  const operator = await world.api.loginAs('OPERATOR');
  const screen = await world.openScreen(operator);
  expect(await screen.emit('manual_drive', { vehicleId: id, linear: 'fast', angular: 0 })).toEqual({ ok: false, error: '速度の指定が正しくありません' });
  expect(await screen.emit('manual_drive', { linear: 0, angular: 0 })).toEqual({ ok: false, error: '車両IDが指定されていません' });
});

// ---- 手動操縦の終わり方（spec/remote-operation/manual-drive.feature）----
// Background：AGV-01 が登録されていて、オペレーター「tanaka」と「suzuki」が、それぞれ別の端末でログインしている。
// 車両の ID はテストごとに変える（緊急停止の覚えなど、backend がメモリに持つ状態は、同じファイルのテストの間で残る）

/** 「tanaka」と「suzuki」が、それぞれ別の端末でログインしている */
async function tanakaAndSuzuki() {
  const tanaka = await world.api.loginAs('OPERATOR', 'tanaka');
  const suzuki = await world.api.loginAs('OPERATOR', 'suzuki');
  return { tanaka, suzuki, tanakaScreen: await world.openScreen(tanaka), suzukiScreen: await world.openScreen(suzuki) };
}

test('REMOTE-025 電池が 5% の車両でも、手動操縦を始めさせる', async () => {
  const id = 'AGV-01-battery5';
  await givenVehicle({ id, status: VehicleStatus.IDLE, batteryLevel: 5 });
  const { tanakaScreen, suzukiScreen } = await tanakaAndSuzuki();

  expect(await tanakaScreen.emit('manual_drive_start', { vehicleId: id })).toEqual({ ok: true });
  // 手動操縦中になり、操縦している端末は「tanaka」の端末（ほかの端末は始められず、tanaka の端末からは速さを送れる）
  expect(await suzukiScreen.emit('manual_drive_start', { vehicleId: id })).toEqual({ ok: false, error: 'tanaka さんが操縦中です' });
  expect(await tanakaScreen.emit('manual_drive', { vehicleId: id, linear: 0.1, angular: 0 })).toEqual({ ok: true });
  await world.vehicles.waitForCommand(id, (c) => c.action === 'MANUAL_DRIVE' && c.linear === 0.1);
});

test('REMOTE-061 速さの指示が数でなければ、断り、何も送らない（操縦は続く）', async () => {
  const id = 'AGV-01-nan';
  await givenVehicle({ id });
  const { tanaka, tanakaScreen, suzukiScreen } = await tanakaAndSuzuki();
  expect(await tanakaScreen.emit('manual_drive_start', { vehicleId: id })).toEqual({ ok: true });

  expect(await tanakaScreen.emit('manual_drive', { vehicleId: id, linear: '速く', angular: 0 })).toEqual({ ok: false, error: '速度の指定が正しくありません' });
  await world.flushCommands(tanaka);
  // 前のテストの命令が遅れて届くことがあるので、この車両の分だけを見る（16.1）
  expect(world.vehicles.commandsFor(id)).toEqual([]);

  // 「tanaka」の操縦は続く（ほかの端末は始められず、記録に終わりは残らない）
  expect(await suzukiScreen.emit('manual_drive_start', { vehicleId: id })).toEqual({ ok: false, error: 'tanaka さんが操縦中です' });
  await eventually(async () => expect(await logsOf(id)).toEqual([{ level: LogLevel.INFO, message: '手動操縦を開始しました（操作: tanaka）' }]));
});

test.each([
  ['「tanaka」の端末と運行管理システムの接続が切れる', 'disconnect', '画面の接続が切れた'],
  ['「suzuki」が運行管理システムから AGV-01 に緊急停止をかける', 'estop', '緊急停止'],
] as const)('REMOTE-043 操縦している端末の接続が切れた・緊急停止をかけたなら、すぐ車両を止め、操縦を終えて理由を記録する（%s）', async (_event, kind, reason) => {
  const id = `AGV-01-end-${kind}`;
  const other = `AGV-02-end-${kind}`;
  await givenVehicle({ id });
  await givenSetting('dispatch.auto_enabled', 'ON');
  const { tanakaScreen, suzukiScreen } = await tanakaAndSuzuki();
  expect(await tanakaScreen.emit('manual_drive_start', { vehicleId: id })).toEqual({ ok: true });

  // 自動割り当てが走ったことを見るための、割り当て待ちのタスクと空いている車両（DB に直接置くので、ここでは自動割り当ては走らない）。
  // AGV-01 は緊急停止すると割り当てに使えないので、もう1台置く
  const taskId = `X-end-${kind}`;
  await givenVehicle({ id: other });
  await givenTask({ id: taskId, title: 'タスクX', startLocation: 'Dock-A', targetLocation: 'Dock-B' });
  expect((await testDb().task.findUniqueOrThrow({ where: { id: taskId } })).status).toBe(TaskStatus.PENDING);

  if (kind === 'disconnect') tanakaScreen.close();
  else expect(await suzukiScreen.emit('manual_emergency_stop', { vehicleId: id })).toEqual({ ok: true });

  // 止まる指示（前へ 0 m/s・回転 0 rad/s）が送られる（操縦を始めただけで動かしていないので、見回りの止める指示は入らない）
  await world.vehicles.waitForCommand(id, (c) => c.action === 'MANUAL_DRIVE' && c.linear === 0 && c.angular === 0);
  // AGV-01 は手動操縦中でなくなる（手動操縦中の利用者は別の端末からログインできないが、終わったのでログインできる）
  await eventually(async () => expect((await world.api.loginAs('OPERATOR', 'tanaka')).user?.username).toBe('tanaka'));
  // 記録に、お知らせとして理由付きの終わりが残る
  await eventually(async () =>
    expect(await logsOf(id)).toContainEqual({ level: LogLevel.INFO, message: `手動操縦を終了しました（${reason}・操作: tanaka）` }),
  );
  // 見回り（テストでは1時間ごと）を待たずに自動割り当てが走り、割り当て待ちのタスクをどちらかの車両に割り当てる
  const assigned = (c: Record<string, unknown>) => c.type === 'TASK_ASSIGN' && c.taskId === taskId;
  await eventually(() => expect([...world.vehicles.commandsFor(id), ...world.vehicles.commandsFor(other)].some(assigned)).toBe(true));
});
