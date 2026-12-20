// 単発の命令（一時停止・再開・積み降ろし完了・地点へ移動・ホームへ戻る・現在地の設定）を外から確かめるテスト。
// シナリオは spec/remote-operation/vehicle-commands.feature（REMOTE-068 は manual-drive.feature）。続きは vehicle-command-more.test.ts。
// シナリオに無い今の動きは、ID を付けず「（今の動き）」の名前にする。
// 外の窓口（画面の Socket.IO・MQTT・DB）だけを通す（docs/architecture.md の 16.1）
//
// 書いていないもの：
//   - 車両との通信網につながっていないときの返事（REMOTE-007「命令がまだ車両に届いていません」）… テストの中でブローカーとの接続だけを切る手段が無い。
//     単体テスト（src/remote-operation/application/remoteOperation.test.ts）で確かめる
import { expect, test } from 'vitest';
import { LogLevel, TaskStatus, VehicleStatus } from '@prisma/client';
import { eventually, givenTask, givenVehicle, setupScenario, testDb, type Screen } from '../../support';

const world = setupScenario();

// 送った命令を記録したことが、運行管理システムを開いている全員（送った人・ほかの人）の画面に届く
async function waitForLogOnScreens(screens: Screen[], vehicleId: string, message: string) {
  for (const s of screens) {
    expect(await s.waitForEvent<Record<string, unknown>>('log:new', (p) => p.vehicleId === vehicleId && p.message === message)).toMatchObject({ level: 'INFO' });
  }
}

test.each([
  ['地点 Dock-B へ移動', { type: 'GOTO', target: 'Dock-B' }, { type: 'GOTO', target: 'Dock-B' }, 'Dock-B へ移動'],
  ['ホームへ戻る', { type: 'RETURN_HOME' }, { type: 'RETURN_HOME' }, 'ホームへ戻る'],
  ['現在地を x 1.0・y 2.0・向き 1.57 ラジアンに設定', { type: 'SET_POSE', x: 1.0, y: 2.0, theta: 1.57 }, { action: 'SET_POSE', x: 1, y: 2, theta: 1.57 }, '現在地を設定（x 1.00 / y 2.00 / 向き 90°）'],
  ['一時停止', { type: 'PAUSE' }, { action: 'PAUSE' }, '一時停止'],
  ['再開', { type: 'RESUME' }, { action: 'RESUME' }, '再開'],
] as const)('REMOTE-001 待機中の車両に「%s」を送ったら、車両に命令を送り、記録に残し、全員に知らせる', async (_label, data, command, desc) => {
  const id = `C-send-${data.type}`;
  await givenVehicle({ id });
  const operator = await world.api.loginAs('OPERATOR');
  const screen = await world.openScreen(operator);
  const otherScreen = await world.openScreen(await world.api.loginAs('VIEWER'));
  expect(await screen.emit('vehicle_command', { vehicleId: id, ...data })).toEqual({ ok: true });
  expect(await world.vehicles.waitForCommand(id)).toEqual(command);
  const message = `${desc}を指示しました（操作: ${operator.user!.username}）`;
  await eventually(async () => {
    const logs = await testDb().vehicleLog.findMany({ where: { vehicleId: id } });
    expect(logs.map((l) => ({ level: l.logLevel, message: l.message }))).toEqual([{ level: LogLevel.INFO, message }]);
  });
  await waitForLogOnScreens([screen, otherScreen], id, message);
});

test.each([
  ['REMOTE-052', '地点名も座標も付けない地点へ移動', 'OPERATOR', { vehicleId: 'C-x', type: 'GOTO' }, '移動先が指定されていません'],
  ['REMOTE-052', '地点名が空白だけで、座標が x 3.0 だけの地点へ移動', 'OPERATOR', { vehicleId: 'C-x', type: 'GOTO', target: '   ', x: 3.0 }, '移動先が指定されていません'],
  ['REMOTE-052', '向きを付けない現在地の設定', 'OPERATOR', { vehicleId: 'C-x', type: 'SET_POSE', x: 1.0, y: 2.0 }, '現在地の指定が正しくありません'],
  ['REMOTE-052', '決まっていない種類（前へ跳ぶ）の命令', 'OPERATOR', { vehicleId: 'C-x', type: 'JUMP_FORWARD' }, '命令の種類が正しくありません'],
  ['REMOTE-052', '車両を指定しない一時停止', 'OPERATOR', { type: 'PAUSE' }, '車両IDが指定されていません'],
  ['REMOTE-002', '閲覧者からの一時停止', 'VIEWER', { vehicleId: 'C-x', type: 'PAUSE' }, '閲覧のみの権限では操作できません'],
  ['REMOTE-003', '未登録の車両への一時停止', 'OPERATOR', { vehicleId: 'C-none', type: 'PAUSE' }, '車両が見つかりません'],
] as const)('%s 単発の命令を断り、何も送らず、記録も増やさない：%s', async (_id, _label, role, data, error) => {
  await givenVehicle({ id: 'C-x' });
  const user = await world.api.loginAs(role);
  const screen = await world.openScreen(user);
  expect(await screen.emit('vehicle_command', data)).toEqual({ ok: false, error });
  await world.flushCommands(await world.api.loginAs('OPERATOR', '印を送る人'));
  // 前のテストの命令が遅れて届くことがあるので、この車両の分だけを見る（16.1）
  expect([...world.vehicles.commandsFor('C-x'), ...world.vehicles.commandsFor('C-none')]).toEqual([]);
  expect(await testDb().vehicleLog.count({ where: { vehicleId: 'C-x' } })).toBe(0);
});

test.each([
  ['通信断', VehicleStatus.OFFLINE, 'オフラインの車両には送れません'],
  ['異常停止中', VehicleStatus.ERROR, '異常中の車両には送れません。先に緊急状態を解除してください'],
])('（今の動き）%s の車両には送れない', async (_label, status, error) => {
  const id = `C-${status}`;
  await givenVehicle({ id, status });
  const operator = await world.api.loginAs('OPERATOR');
  const screen = await world.openScreen(operator);
  expect(await screen.emit('vehicle_command', { vehicleId: id, type: 'RESUME' })).toEqual({ ok: false, error });
});

// 車両をタスクや手動操縦の途中にする。task はタスクXの状態（割り当て待ちなら車両には割り当てない）、driving はその画面から手動操縦を始めるか
async function givenBusyVehicle(id: string, screen: Screen, busy: { task?: TaskStatus; driving?: boolean }) {
  await givenVehicle({ id, status: busy.task === TaskStatus.IN_PROGRESS && !busy.driving ? VehicleStatus.RUNNING : VehicleStatus.IDLE });
  // 手動操縦はタスクを持つ車両では始められないので、先に始めてからタスクを置く
  if (busy.driving) expect(await screen.emit('manual_drive_start', { vehicleId: id })).toEqual({ ok: true });
  if (busy.task) await givenTask({ id: `X-${id}`, title: 'タスクX', status: busy.task, ...(busy.task === TaskStatus.PENDING ? {} : { assignedVehicleId: id }) });
}

const isMoveCommand = (c: Record<string, unknown>) => c.type === 'GOTO' || c.type === 'RETURN_HOME' || c.action === 'SET_POSE';
const HAS_TASK = 'タスクを実行中です。先にタスクを中止してください';
const DRIVING = '手動操縦中です。操縦をやめてから操作してください';

test.each([
  ['タスクXを実行中', 'run-goto', { task: TaskStatus.IN_PROGRESS }, { type: 'GOTO', target: 'Dock-B' }, HAS_TASK],
  ['タスクXを実行中', 'run-home', { task: TaskStatus.IN_PROGRESS }, { type: 'RETURN_HOME' }, HAS_TASK],
  ['タスクXが割り当て済み', 'assigned-home', { task: TaskStatus.ASSIGNED }, { type: 'RETURN_HOME' }, HAS_TASK],
  ['手動操縦中', 'drive-goto', { driving: true }, { type: 'GOTO', target: 'Dock-B' }, DRIVING],
  ['手動操縦中で、タスクXも実行中', 'drive-run-home', { driving: true, task: TaskStatus.IN_PROGRESS }, { type: 'RETURN_HOME' }, DRIVING],
] as const)('REMOTE-004 %s の車両への地点へ移動・ホームへ戻る（%s）は断り、何も送らず、記録も増やさない', async (_label, name, busy, data, error) => {
  const id = `C-busy-${name}`;
  const operator = await world.api.loginAs('OPERATOR');
  const screen = await world.openScreen(operator);
  await givenBusyVehicle(id, screen, busy);
  const before = await testDb().vehicleLog.count({ where: { vehicleId: id } });

  expect(await screen.emit('vehicle_command', { vehicleId: id, ...data })).toEqual({ ok: false, error });
  await world.flushCommands(await world.api.loginAs('OPERATOR', '印を送る人'));
  // 手動操縦中なら、手動操縦の見回りが送る止める指示（速さ 0）は数えない
  const sent = world.vehicles.commandsFor(id);
  expect('driving' in busy ? sent.filter(isMoveCommand) : sent).toEqual([]);
  expect(await testDb().vehicleLog.count({ where: { vehicleId: id } })).toBe(before);
});

test.each([
  ['タスクXを実行中', '一時停止', { task: TaskStatus.IN_PROGRESS }, 'PAUSE'],
  ['タスクXを実行中', '再開', { task: TaskStatus.IN_PROGRESS }, 'RESUME'],
  ['タスクXを実行中', '積み降ろし完了', { task: TaskStatus.IN_PROGRESS }, 'CONFIRM'],
  ['手動操縦中で、タスクXは割り当て待ち', '一時停止', { driving: true, task: TaskStatus.PENDING }, 'PAUSE'],
] as const)('REMOTE-005 %s の車両にも「%s」を送り、記録に残す。タスクXの状態は変わらない', async (_label, desc, busy, type) => {
  const id = `C-busy-ok-${type}-${'driving' in busy ? 'drive' : 'run'}`;
  const operator = await world.api.loginAs('OPERATOR');
  const screen = await world.openScreen(operator);
  await givenBusyVehicle(id, screen, busy);

  expect(await screen.emit('vehicle_command', { vehicleId: id, type })).toEqual({ ok: true });
  expect(await world.vehicles.waitForCommand(id, (c) => c.action === type)).toEqual({ action: type });
  await eventually(async () => {
    const logs = await testDb().vehicleLog.findMany({ where: { vehicleId: id, message: { endsWith: `を指示しました（操作: ${operator.user!.username}）` } } });
    expect(logs.map((l) => ({ level: l.logLevel, message: l.message }))).toEqual([
      { level: LogLevel.INFO, message: `${desc}を指示しました（操作: ${operator.user!.username}）` },
    ]);
  });
  expect((await testDb().task.findUniqueOrThrow({ where: { id: `X-${id}` } })).status).toBe(busy.task);
  // 画面を閉じて手動操縦が終わると、割り当て待ちのタスクXが自動で割り当てられうるので、次のテストに持ち越さないよう消しておく
  await testDb().task.delete({ where: { id: `X-${id}` } });
});

const POSE = { x: 1, y: 2, theta: 0 };

test.each([
  ['タスクを実行中で、一時停止中', 'paused'],
  ['タスクを実行中で、自己位置を見失っただけで異常停止中', 'lost'],
  ['手動操縦中', 'driving'],
] as const)('REMOTE-080 %s の車両には、現在地の設定を送り、車両の記録に残す', async (_label, how) => {
  const id = `C-pose-${how}`;
  await givenVehicle({ id, status: how === 'driving' ? VehicleStatus.IDLE : VehicleStatus.RUNNING });
  if (how !== 'driving') await givenTask({ id: `T-${id}`, status: TaskStatus.IN_PROGRESS, assignedVehicleId: id });
  const operator = await world.api.loginAs('OPERATOR');
  const screen = await world.openScreen(operator);
  if (how === 'driving') expect(await screen.emit('manual_drive_start', { vehicleId: id })).toEqual({ ok: true });
  if (how === 'lost') {
    await world.vehicles.emergency(id, { code: 'LOCALIZATION_LOST', reason: 'LOCALIZATION_LOST' });
    await eventually(async () => expect((await testDb().vehicle.findUnique({ where: { id } }))?.status).toBe(VehicleStatus.ERROR));
  }
  if (how === 'paused') {
    await world.vehicles.telemetry(id, { status: 'RUNNING', battery: 80, x: 0, y: 0, paused: true });
    // 一時停止中だと覚えるまでは断られる（断っている間は何も送らない）
    await eventually(async () => expect(await screen.emit('vehicle_command', { vehicleId: id, type: 'SET_POSE', ...POSE })).toEqual({ ok: true }));
  } else {
    expect(await screen.emit('vehicle_command', { vehicleId: id, type: 'SET_POSE', ...POSE })).toEqual({ ok: true });
  }
  expect(await world.vehicles.waitForCommand(id, (c) => c.action === 'SET_POSE')).toEqual({ action: 'SET_POSE', ...POSE });
  await eventually(async () => {
    const logs = await testDb().vehicleLog.findMany({ where: { vehicleId: id, message: { startsWith: '現在地を設定' } } });
    expect(logs.map((l) => ({ level: l.logLevel, message: l.message }))).toEqual([
      { level: LogLevel.INFO, message: `現在地を設定（x 1.00 / y 2.00 / 向き 0°）を指示しました（操作: ${operator.user!.username}）` },
    ]);
  });
});

test('REMOTE-081 タスクを実行中で走っている車両への現在地の設定は、断り、何も送らない', async () => {
  const id = 'C-pose-running';
  await givenVehicle({ id, status: VehicleStatus.RUNNING });
  await givenTask({ id: `T-${id}`, status: TaskStatus.IN_PROGRESS, assignedVehicleId: id });
  const tanaka = await world.api.loginAs('OPERATOR', 'tanaka');
  const screen = await world.openScreen(tanaka);
  const before = await testDb().vehicleLog.count({ where: { vehicleId: id } });
  expect(await screen.emit('vehicle_command', { vehicleId: id, type: 'SET_POSE', ...POSE })).toEqual({ ok: false, error: 'タスクを実行中です。先に一時停止してください' });
  await world.flushCommands(tanaka);
  expect(world.vehicles.commandsFor(id)).toEqual([]);
  expect(await testDb().vehicleLog.count({ where: { vehicleId: id } })).toBe(before);
});

test.each([
  ['GOTO', 'Dock-B', 'COMPLETED', 'Dock-B に着きました', LogLevel.INFO, '地点へ移動（Dock-B）が完了しました', { vehicleMessage: 'Dock-B に着きました' }],
  ['GOTO', 'Dock-B', 'FAILED', 'Dock-B へ移動できませんでした', LogLevel.ERROR, '地点へ移動（Dock-B）に失敗しました', { vehicleMessage: 'Dock-B へ移動できませんでした' }],
  ['RETURN_HOME', 'Home', 'COMPLETED', 'Home に着きました', LogLevel.INFO, 'ホームへ戻る（Home）が完了しました', { vehicleMessage: 'Home に着きました' }],
  ['RETURN_HOME', null, 'FAILED', null, LogLevel.ERROR, 'ホームへ戻る（行き先不明）に失敗しました', null],
] as const)(
  'REMOTE-008 タスクではない移動（%s・行き先 %s）が %s だったと車両が知らせてきたら、記録に残し、車両の言葉は技術の詳細に入れる',
  async (command, goal, status, message, level, text, details) => {
    const id = `C-move-${command}-${status}`;
    await givenVehicle({ id });
    await world.vehicles.publish(id, 'task', { taskId: null, command, status, ...(goal ? { goal } : {}), ...(message ? { message } : {}) });
    await eventually(async () => {
      const logs = await testDb().vehicleLog.findMany({ where: { vehicleId: id } });
      expect(logs.map((l) => ({ level: l.logLevel, message: l.message, details: l.details }))).toEqual([{ level, message: text, details }]);
    });
  },
);

test('REMOTE-056 車両の持つ地図に無い地点への移動に失敗したら、異常として記録し、車両の言葉は技術の詳細に入れる', async () => {
  const id = 'C-move-unknown-goal';
  await givenVehicle({ id });
  // 運行管理システムの地図にはあって車両の地図に無い地点は、テストでは作れないので、車両の失敗の知らせだけを流す
  await world.vehicles.publish(id, 'task', { taskId: null, command: 'GOTO', goal: 'Dock-C', status: 'FAILED', message: "行き先 'Dock-C' が waypoints に見つかりません" });
  await eventually(async () => {
    const logs = await testDb().vehicleLog.findMany({ where: { vehicleId: id, logLevel: LogLevel.ERROR } });
    expect(logs.map((l) => ({ message: l.message, details: l.details }))).toEqual([
      { message: '地点へ移動（Dock-C）に失敗しました', details: { vehicleMessage: "行き先 'Dock-C' が waypoints に見つかりません" } },
    ]);
  });
});

test('REMOTE-079 使用する地図に無い地点への「地点へ移動」は断り、何も送らない', async () => {
  const id = 'C-goto-unknown';
  await givenVehicle({ id });
  const screen = await world.openScreen(await world.api.loginAs('OPERATOR'));
  expect(await screen.emit('vehicle_command', { vehicleId: id, type: 'GOTO', target: 'Dock-Z' })).toEqual({
    ok: false,
    error: '行き先「Dock-Z」が地図 demo_map にありません',
  });
  await world.flushCommands(await world.api.loginAs('OPERATOR', '印を送る人'));
  expect(world.vehicles.commandsFor(id)).toEqual([]);
  expect(await testDb().vehicleLog.count({ where: { vehicleId: id } })).toBe(0);
});

const REFUSED_IN_EMERGENCY = { ok: false, error: '異常中の車両には送れません。先に緊急状態を解除してください' };

// 運行管理システムから緊急停止をかける（車両からの異常停止中の知らせは、まだ届いていない）
async function webEstop(vehicleId: string) {
  const other = await world.openScreen(await world.api.loginAs('OPERATOR', '止める人'));
  expect(await other.emit('manual_emergency_stop', { vehicleId })).toEqual({ ok: true });
  await world.vehicles.waitForCommand(vehicleId, (c) => c.action === 'EMERGENCY_STOP');
}

test.each([
  ['Web から緊急停止', 'web'],
  ['自己位置を見失っただけ', 'LOCALIZATION_LOST'],
  ['解除待ちの緊急停止がある', 'pending'],
] as const)('REMOTE-077 異常停止中の車両にも、一時停止を送り、車両の記録に残す（%s）', async (_label, how) => {
  const id = `C-pause-${how}`;
  await givenVehicle({ id, status: how === 'pending' ? VehicleStatus.IDLE : VehicleStatus.RUNNING });
  if (how === 'web' || how === 'pending') await webEstop(id);
  if (how === 'web') await world.vehicles.emergency(id, { code: 'WEB_ESTOP', reason: 'Web から緊急停止されました' });
  if (how === 'LOCALIZATION_LOST') await world.vehicles.emergency(id, { code: how, reason: how });
  if (how !== 'pending') await eventually(async () => expect((await testDb().vehicle.findUnique({ where: { id } }))?.status).toBe(VehicleStatus.ERROR));
  else expect((await testDb().vehicle.findUnique({ where: { id } }))?.status).toBe(VehicleStatus.IDLE);

  const operator = await world.api.loginAs('OPERATOR');
  const screen = await world.openScreen(operator);
  expect(await screen.emit('vehicle_command', { vehicleId: id, type: 'PAUSE' })).toEqual({ ok: true });
  expect(await world.vehicles.waitForCommand(id, (c) => c.action === 'PAUSE')).toEqual({ action: 'PAUSE' });
  await eventually(async () => {
    const logs = await testDb().vehicleLog.findMany({ where: { vehicleId: id, message: { startsWith: '一時停止' } } });
    expect(logs.map((l) => ({ level: l.logLevel, message: l.message }))).toEqual([
      { level: LogLevel.INFO, message: `一時停止を指示しました（操作: ${operator.user!.username}）` },
    ]);
  });
});

test('REMOTE-003 異常停止中の車両には、再開を送らない', async () => {
  const id = 'C-resume-error';
  await givenVehicle({ id, status: VehicleStatus.ERROR });
  const screen = await world.openScreen(await world.api.loginAs('OPERATOR'));
  expect(await screen.emit('vehicle_command', { vehicleId: id, type: 'RESUME' })).toEqual(REFUSED_IN_EMERGENCY);
  expect(world.vehicles.commandsFor(id)).toEqual([]);
  expect(await testDb().vehicleLog.count({ where: { vehicleId: id } })).toBe(0);
});

test('REMOTE-058 緊急停止をかけた直後で、車両の知らせの前でも、地点へ移動を断る', async () => {
  const id = 'C-goto-pending';
  await givenVehicle({ id });
  await webEstop(id);
  const before = await testDb().vehicleLog.count({ where: { vehicleId: id } });
  const screen = await world.openScreen(await world.api.loginAs('OPERATOR'));
  expect(await screen.emit('vehicle_command', { vehicleId: id, type: 'GOTO', target: 'Dock-B' })).toEqual(REFUSED_IN_EMERGENCY);
  expect(world.vehicles.commandsFor(id).filter((c) => c.type === 'GOTO')).toEqual([]);
  expect(await testDb().vehicleLog.count({ where: { vehicleId: id } })).toBe(before);
});

test('REMOTE-068 緊急停止をかけた直後で、車両の知らせの前でも、手動操縦を断る', async () => {
  const id = 'C-drive-pending';
  await givenVehicle({ id });
  await webEstop(id);
  const before = await testDb().vehicleLog.count({ where: { vehicleId: id } });
  const screen = await world.openScreen(await world.api.loginAs('OPERATOR'));
  expect(await screen.emit('manual_drive_start', { vehicleId: id })).toEqual({ ok: false, error: '異常中の車両は操縦できません。先に緊急状態を解除してください' });
  expect(world.vehicles.commandsFor(id).filter((c) => c.action === 'MANUAL_DRIVE')).toEqual([]);
  expect(await testDb().vehicleLog.count({ where: { vehicleId: id } })).toBe(before);
});

// 車両の記録を保存できないときを起こす：テスト用の DB に、この車両の記録の書き込みだけを断るトリガーを置く
// （運行管理システムの外で起きる DB の失敗の代わり。中の部品は差し替えない。DISPATCH-026 と同じやり方）
// シナリオのテストのファイルは1つずつ順に回る（vitest.scenarios.config.mts の fileParallelism: false）ので、ほかのファイルのトリガーと同時には置かれない
test('REMOTE-053 車両の記録を書けなかったら、命令を送らずに「命令を送れませんでした」と返す', async () => {
  const id = 'AGV-01-log-fails';
  await givenVehicle({ id, status: VehicleStatus.IDLE });
  const tanaka = await world.api.loginAs('OPERATOR', 'tanaka');
  const screen = await world.openScreen(tanaka);
  const db = testDb();
  await db.$executeRawUnsafe(`
    CREATE OR REPLACE FUNCTION scenario_fail_vehicle_log() RETURNS trigger AS $$
    BEGIN
      IF NEW.vehicle_id = '${id}' THEN RAISE EXCEPTION 'シナリオのテスト: 記録の保存先が応答しない'; END IF;
      RETURN NEW;
    END $$ LANGUAGE plpgsql`);
  await db.$executeRawUnsafe('CREATE TRIGGER scenario_fail_vehicle_log BEFORE INSERT ON vehicle_logs FOR EACH ROW EXECUTE FUNCTION scenario_fail_vehicle_log()');
  try {
    expect(await screen.emit('vehicle_command', { vehicleId: id, type: 'RETURN_HOME' })).toEqual({ ok: false, error: '命令を送れませんでした' });
    await world.flushCommands(tanaka);
    // 前のテストの命令が遅れて届くことがあるので、この車両の分だけを見る（16.1）
    expect(world.vehicles.commandsFor(id)).toEqual([]);
    expect(await db.vehicleLog.count({ where: { vehicleId: id } })).toBe(0);
  } finally {
    await db.$executeRawUnsafe('DROP TRIGGER IF EXISTS scenario_fail_vehicle_log ON vehicle_logs');
    await db.$executeRawUnsafe('DROP FUNCTION IF EXISTS scenario_fail_vehicle_log()');
  }
});
