// 手動操縦（遠隔操作）の今の動きを外から固定するテスト。シナリオ（spec/remote-operation/）はまだ無いので、ID は付けず「（今の動き）」の名前にする。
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

test('（今の動き）操縦を始める → 速さを送る → やめる。速さは上限で切り、記録は開始と終了だけ', async () => {
  const id = 'R-drive';
  await givenVehicle({ id });
  const operator = await world.api.loginAs('OPERATOR');
  const screen = await world.openScreen(operator);
  const name = operator.user!.username;

  expect(await screen.emit('manual_drive_start', { vehicleId: id })).toEqual({ ok: true });
  // もう一度押しても、同じ画面なら記録は増えない
  expect(await screen.emit('manual_drive_start', { vehicleId: id })).toEqual({ ok: true });
  expect(await screen.emit('manual_drive', { vehicleId: id, linear: 1.0, angular: -5 })).toEqual({ ok: true });
  expect(await screen.emit('manual_drive', { vehicleId: id, linear: '0.123', angular: 0.456 })).toEqual({ ok: true });
  expect(await screen.emit('manual_drive', { vehicleId: id, linear: 0, angular: 0 })).toEqual({ ok: true });
  expect(await screen.emit('manual_drive_end', { vehicleId: id })).toEqual({ ok: true });

  await world.vehicles.waitForCommand(id, (c) => c.linear === 0 && world.vehicles.commandsFor(id).length === 4);
  expect(world.vehicles.commandsFor(id)).toEqual([
    { action: 'MANUAL_DRIVE', linear: 0.3, angular: -1 },
    { action: 'MANUAL_DRIVE', linear: 0.12, angular: 0.46 },
    { action: 'MANUAL_DRIVE', linear: 0, angular: 0 },
    { action: 'MANUAL_DRIVE', linear: 0, angular: 0 },
  ]);
  await eventually(async () =>
    expect(await logsOf(id)).toEqual([
      { level: LogLevel.INFO, message: `手動操縦を開始しました（操作: ${name}）` },
      { level: LogLevel.INFO, message: `手動操縦を終了しました（操作: ${name}）` },
    ]),
  );
});

test('（今の動き）「操縦を始める」を経ずに速さが届いたら、そこで操縦を始める', async () => {
  const id = 'R-implicit';
  await givenVehicle({ id });
  const operator = await world.api.loginAs('OPERATOR');
  const screen = await world.openScreen(operator);
  expect(await screen.emit('manual_drive', { vehicleId: id, linear: 0.1, angular: 0 })).toEqual({ ok: true });
  await world.vehicles.waitForCommand(id, (c) => c.linear === 0.1);
  await eventually(async () => expect(await logsOf(id)).toEqual([{ level: LogLevel.INFO, message: `手動操縦を開始しました（操作: ${operator.user!.username}）` }]));
});

test('（今の動き）ほかの人が操縦中の車両は、始められず、速さも送れない。止める指示（0）も送れない', async () => {
  const id = 'R-occupied';
  await givenVehicle({ id });
  const first = await world.api.loginAs('OPERATOR', '先の人');
  const second = await world.api.loginAs('ADMIN', '後の人');
  const firstScreen = await world.openScreen(first);
  const secondScreen = await world.openScreen(second);
  expect(await firstScreen.emit('manual_drive_start', { vehicleId: id })).toEqual({ ok: true });

  const busy = { ok: false, error: '先の人 さんが操縦中です' };
  expect(await secondScreen.emit('manual_drive_start', { vehicleId: id })).toEqual(busy);
  expect(await secondScreen.emit('manual_drive', { vehicleId: id, linear: 0.1, angular: 0 })).toEqual(busy);
  expect(await secondScreen.emit('manual_drive', { vehicleId: id, linear: 0, angular: 0 })).toEqual(busy);
  // ほかの人の「やめる」は無視する（返事は ok）
  expect(await secondScreen.emit('manual_drive_end', { vehicleId: id })).toEqual({ ok: true });
  expect(await firstScreen.emit('manual_drive', { vehicleId: id, linear: 0.1, angular: 0 })).toEqual({ ok: true });

  await world.flushCommands(first);
  // 前のテストの命令が遅れて届くことがあるので、この車両の分だけを見る（16.1）。
  // 先の人の速さより前には何も送られていない（後の人の速さも 0 も送られていない）。
  // そのあとには、手動操縦の見回り（0.6 秒速さが途切れたら止める。本物の時計）の止める指示（速さ 0）だけが入りうる
  const commands = world.vehicles.commandsFor(id);
  expect(commands[0]).toEqual({ action: 'MANUAL_DRIVE', linear: 0.1, angular: 0 });
  expect(commands.slice(1).every((c) => c.action === 'MANUAL_DRIVE' && c.linear === 0 && c.angular === 0)).toBe(true);
  expect(commands.length).toBeLessThanOrEqual(2);
});

test('（今の動き）同じ利用者でも、別の画面からは操縦できない', async () => {
  const id = 'R-socket';
  await givenVehicle({ id });
  const operator = await world.api.loginAs('OPERATOR');
  const a = await world.openScreen(operator);
  const b = await world.openScreen(operator);
  expect(await a.emit('manual_drive_start', { vehicleId: id })).toEqual({ ok: true });
  expect(await b.emit('manual_drive_start', { vehicleId: id })).toEqual({ ok: false, error: `${operator.user!.username} さんが操縦中です` });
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

test('（今の動き）操縦をやめると、見回りを待たずに自動割り当てが走る', async () => {
  const id = 'R-kick';
  await givenVehicle({ id });
  await givenSetting('dispatch.auto_enabled', 'ON');
  const operator = await world.api.loginAs('OPERATOR');
  const screen = await world.openScreen(operator);
  expect(await screen.emit('manual_drive_start', { vehicleId: id })).toEqual({ ok: true });
  await givenTask({ id: 'X-R-kick', title: 'タスクX', startLocation: 'Dock-A', targetLocation: 'Dock-B' });
  expect((await operator.post<{ assigned: number }>('/dispatch/auto/run')).body.assigned).toBe(0);
  expect(await screen.emit('manual_drive_end', { vehicleId: id })).toEqual({ ok: true });
  await world.vehicles.waitForCommand(id, (c) => c.type === 'TASK_ASSIGN' && c.taskId === 'X-R-kick');
});

test.each([
  ['閲覧者', 'VIEWER', { vehicleId: 'R-refuse' }, '閲覧のみの権限では操縦できません'],
  ['車両IDが無い', 'OPERATOR', {}, '車両IDが指定されていません'],
  ['未登録の車両', 'OPERATOR', { vehicleId: 'R-none' }, '車両が見つかりません'],
] as const)('（今の動き）操縦を始められない：%s', async (_label, role, data, error) => {
  await givenVehicle({ id: 'R-refuse' });
  const user = await world.api.loginAs(role);
  const screen = await world.openScreen(user);
  expect(await screen.emit('manual_drive_start', data)).toEqual({ ok: false, error });
});

test.each([
  ['通信断', { status: VehicleStatus.OFFLINE }, null, 'オフラインの車両は操縦できません'],
  ['異常停止中（原因が分からない）', { status: VehicleStatus.ERROR }, null, '異常中の車両は操縦できません。先に緊急状態を解除してください'],
  ['割り当て済みのタスクがある', {}, TaskStatus.ASSIGNED, 'タスクを実行中の車両は操縦できません。先にタスクを中止してください'],
  ['実行中のタスクがある', {}, TaskStatus.IN_PROGRESS, 'タスクを実行中の車両は操縦できません。先にタスクを中止してください'],
] as const)('（今の動き）%s の車両は操縦できない', async (label, vehicle, taskStatus, error) => {
  const id = `R-state-${label}`;
  await givenVehicle({ id, ...vehicle });
  if (taskStatus) await givenTask({ id: `T-${id}`, status: taskStatus, assignedVehicleId: id });
  const operator = await world.api.loginAs('OPERATOR');
  const screen = await world.openScreen(operator);
  expect(await screen.emit('manual_drive_start', { vehicleId: id })).toEqual({ ok: false, error });
  expect(await screen.emit('manual_drive', { vehicleId: id, linear: 0.1, angular: 0 })).toEqual({ ok: false, error });
  // 止める指示（0）は、車両の状態にかかわらず必ず送る
  expect(await screen.emit('manual_drive', { vehicleId: id, linear: 0, angular: 0 })).toEqual({ ok: true });
  expect(await world.vehicles.waitForCommand(id)).toEqual({ action: 'MANUAL_DRIVE', linear: 0, angular: 0 });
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
