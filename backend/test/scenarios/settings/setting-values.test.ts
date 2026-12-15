// spec/settings/setting-values.feature のシナリオのテスト。外の窓口（HTTP の API・DB）だけを通す（docs/architecture.md の 16.1）
//
// Background の管理者 kanri_a は、テストごとに作ってログインする。設定はどれも既定値なので入れない。
// 端末の側で断ること（SETTINGS-065）は、frontend のテスト（shared/store/settingValue.test.ts）が確かめる。
// 書いていないもの（@ready のまま）：SETTINGS-109（作り直してから）。
// SETTINGS-064・108 は、運行管理システムが全車両に送るところまでを確かめる（車両が効かせるのは edge_ai のテスト。実機での確かめが残るので @ready のまま）
import { expect, test } from 'vitest';
import { ChangeRequestStatus, LogLevel, ReviewDecision, TaskStatus } from '@prisma/client';
import { eventually, FakeVehicles, givenSetting, givenTask, givenVehicle, setupScenario, testDb, TEST_PASSWORD, type ApiClient, type ApiResponse } from '../../support';

const world = setupScenario();

const PLEDGES = ['上記の安全ルールを守り、関係者に周知します。', '問題が起きたときは、直ちに報告し、元の値へ戻す申請をします。', '安全上限を超える運用は行いません。'];

/** 理由・効果・安全のルール案・誓約をそろえて申請する */
const submit = (as: ApiClient, key: string, value: string) =>
  as.post('/change-requests', { key, value, reason: '運用を見直すため', effect: '運用が楽になる', safetyRule: '変えたあと1週間は様子を見る', pledges: PLEDGES });

async function valueOf(as: ApiClient, key: string): Promise<string> {
  const res = await as.get<{ values: Record<string, string> }>('/settings');
  expect(res.status).toBe(200);
  return res.body.values[key];
}

const expectError = (res: ApiResponse, status: number, error: string) => expect({ status: res.status, body: res.body }).toEqual({ status, body: { error } });

// =====================================================================
// Rule: 値は、項目ごとの範囲の中でだけ受け付ける
// =====================================================================

test.each([
  { label: 'ログの保存期間 29', key: 'logRetention', value: '29', def: '90', error: 'ログの保存期間は 30〜365 の範囲で入力してください' },
  { label: 'ログの保存期間 366', key: 'logRetention', value: '366', def: '90', error: 'ログの保存期間は 30〜365 の範囲で入力してください' },
  { label: 'バッテリー警告 9', key: 'battWarn', value: '9', def: '30', error: 'バッテリー警告のしきい値は 10〜50 の範囲で入力してください' },
  { label: 'バッテリー警告 51', key: 'battWarn', value: '51', def: '30', error: 'バッテリー警告のしきい値は 10〜50 の範囲で入力してください' },
  { label: 'バッテリー警告 30.5', key: 'battWarn', value: '30.5', def: '30', error: 'バッテリー警告のしきい値は整数で入力してください' },
  { label: '最高速度 0.51', key: 'maxSpeed', value: '0.51', def: '0.40', error: '最高速度は 0.12〜0.50 の範囲で入力してください' },
  { label: '最高速度「速い」', key: 'maxSpeed', value: '速い', def: '0.40', error: '最高速度は数値で入力してください' },
  { label: '障害物の距離 0.1', key: 'obstacle', value: '0.1', def: '0.45', error: '障害物検知で減速・停止を始める距離は 0.2〜2 の範囲で入力してください' },
  { label: '使用する地図「倉庫 A」', key: 'map', value: '倉庫 A', def: 'demo_map', error: '地図の名前は英数字・「_」「-」で入力してください（例: warehouse_a）' },
  { label: '自動割り当て「on」', key: 'autoDispatch', value: 'on', def: 'OFF', error: '自動割り当ては ON か OFF です' },
  { label: 'ログの保存期間が空', key: 'logRetention', value: '', def: '90', error: '希望する値を入力してください' },
])('SETTINGS-060 範囲の外・整数でない・数でない・地図の名前に空白・小文字の on・空の値（$label）は、申請を断り、値は変わらない', async ({ key, value, def, error }) => {
  const kanri = await world.api.loginAs('ADMIN', 'kanri_a');

  expectError(await submit(kanri, key, value), 400, error);
  // 申請はできず、値は既定値のまま
  expect(await testDb().settingChangeRequest.count()).toBe(0);
  expect(await valueOf(kanri, key)).toBe(def);
});

test.each([
  { label: '割り当てない電池残量を 30 に', key: 'battMin', value: '30' },
  { label: 'バッテリー警告を 20 に', key: 'battWarn', value: '20' },
])('SETTINGS-061 $label して、割り当てない電池残量がバッテリー警告より小さくならなくなる申請は、断り、値は変わらない', async ({ key, value }) => {
  // バッテリー警告 30・割り当てない電池残量 20 は既定値
  const kanri = await world.api.loginAs('ADMIN', 'kanri_a');

  expectError(await submit(kanri, key, value), 400, '「割り当てない電池残量」は「バッテリー警告」より小さくしてください');
  expect(await testDb().settingChangeRequest.count()).toBe(0);
  expect(await valueOf(kanri, 'battWarn')).toBe('30');
  expect(await valueOf(kanri, 'battMin')).toBe('20');
});

// =====================================================================
// Rule: 設定は、ログインしている人ならだれでも見られる
// =====================================================================

test('SETTINGS-062 閲覧者が今の設定を見たら、変えられていない項目は既定値で、10項目すべてを示す', async () => {
  await world.api.loginAs('ADMIN', 'kanri_a');
  const etsuran = await world.api.loginAs('VIEWER', 'etsuran');

  const res = await etsuran.get<{ values: Record<string, string> }>('/settings');

  expect(res.status).toBe(200);
  // 並びも、画面に示す順
  expect(Object.entries(res.body.values)).toEqual([
    ['logRetention', '90'],
    ['loginHours', '12'],
    ['battWarn', '30'],
    ['battMin', '20'],
    ['hours', '終日'],
    ['maxSpeed', '0.40'],
    ['obstacle', '0.45'],
    ['keepout', '未設定'],
    ['map', 'demo_map'],
    ['autoDispatch', 'OFF'],
  ]);
});

// =====================================================================
// Rule: 項目から外したら、その項目の処理中の申請は、承認と反映だけを断る
// =====================================================================

/** 項目から外す前に tanaka が出した「登録地点」の申請（承認待ち）を、DB に直接作る */
async function givenRemovedItemRequest(tanaka: ApiClient) {
  const r = await testDb().settingChangeRequest.create({
    data: {
      settingKey: 'waypoints',
      settingLabel: '登録地点（経由地・目的地）の追加・位置変更',
      rank: 2,
      currentValue: '現在の登録地点',
      requestedValue: '地点Cを足す',
      reason: '前提の申請',
      effect: '前提の効果',
      status: 'PENDING',
      requestedByUserId: tanaka.user!.id,
      requestedByName: tanaka.user!.username,
    },
  });
  return r.id;
}
const statusOf = async (id: string) => (await testDb().settingChangeRequest.findUniqueOrThrow({ where: { id } })).status;

test.each([
  { op: '「kanri_a」が承認する', send: (p: People, id: string) => p.kanri_a.post(`/change-requests/${id}/review`, { decision: 'APPROVE', comment: '' }), error: 'この項目は変更できません', status: 'PENDING' },
  { op: '「kanri_a」がコメントを付けて不承認にする', send: (p: People, id: string) => p.kanri_a.post(`/change-requests/${id}/review`, { decision: 'REJECT', comment: '項目から外したため' }), status: 'REJECTED' },
  { op: '「tanaka」が取り下げる', send: (p: People, id: string) => p.tanaka.post(`/change-requests/${id}/withdraw`), status: 'WITHDRAWN' },
])('SETTINGS-120 項目から外した「登録地点」の承認待ちの申請は、承認を断り、不承認と取り下げは受け付ける（$op）', async ({ send, error, status }) => {
  const p: People = { kanri_a: await world.api.loginAs('ADMIN', 'kanri_a'), tanaka: await world.api.loginAs('OPERATOR', 'tanaka') };
  const id = await givenRemovedItemRequest(p.tanaka);

  const res = await send(p, id);

  if (error) expectError(res, 400, error);
  else expect(res.status).toBe(200);
  expect(await statusOf(id)).toBe(status);
});

interface People {
  kanri_a: ApiClient;
  tanaka: ApiClient;
}

// =====================================================================
// Rule: 設定が変わったら、関係する動きに知らせる
// =====================================================================

/** トークンが有効な長さ（秒）。JWT の中身の exp − iat */
function tokenSeconds(as: ApiClient): number {
  const payload = JSON.parse(Buffer.from(as.token!.split('.')[1], 'base64url').toString()) as { iat: number; exp: number };
  return payload.exp - payload.iat;
}

test('SETTINGS-104 「ログインが有効な時間」は L1 で、変えた値は次にログインしたときから効き、ログインしている端末はそのまま', async () => {
  const kanri = await world.api.loginAs('ADMIN', 'kanri_a');
  const tanaka = await world.api.loginAs('OPERATOR', 'tanaka');
  expect(tokenSeconds(tanaka)).toBe(12 * 60 * 60);

  // L1 なので、管理者が申請なしで直接変えられる
  const res = await kanri.post('/settings/direct', { key: 'loginHours', value: '1', signature: TEST_PASSWORD });

  expect(res.status).toBe(201);
  expect(await valueOf(kanri, 'loginHours')).toBe('1');
  // ログインしている tanaka の端末はそのまま（ログインしてから 12 時間有効なトークンのまま、使える）
  expect((await tanaka.get('/settings')).status).toBe(200);
  // このあとログインした人は、1 時間で有効でなくなる
  const etsuran = await world.api.loginAs('VIEWER', 'etsuran');
  expect(tokenSeconds(etsuran)).toBe(60 * 60);
});

/**
 * L3 の項目 key を value にする申請を、管理者 kanri_b・kanri_c が承認した変更待ちの形で DB に作り、kanri_b がサインを付けて反映する。
 * 申請したのは Background の kanri_a
 */
async function applyL3(kanri_a: ApiClient, key: 'maxSpeed' | 'obstacle', label: string, from: string, value: string) {
  const kanri_b = await world.api.loginAs('ADMIN', 'kanri_b');
  const kanri_c = await world.api.loginAs('ADMIN', 'kanri_c');
  const r = await testDb().settingChangeRequest.create({
    data: {
      settingKey: key,
      settingLabel: label,
      rank: 3,
      currentValue: from,
      requestedValue: value,
      reason: '運用を見直すため',
      effect: '接触の危険が減る',
      safetyRule: '変えたあと1週間は様子を見る',
      pledgedAt: new Date(),
      pledges: PLEDGES,
      status: ChangeRequestStatus.APPROVED,
      requestedByUserId: kanri_a.user!.id,
      requestedByName: 'kanri_a',
    },
  });
  for (const by of [kanri_b, kanri_c]) {
    await testDb().settingChangeReview.create({ data: { requestId: r.id, userId: by.user!.id, reviewerName: by.user!.username, decision: ReviewDecision.APPROVE } });
  }
  return kanri_b.post(`/change-requests/${r.id}/apply`, { signature: TEST_PASSWORD });
}

/** あとから車両との通信網につながった車両の代わりに、つなぎ直して、覚えられていた走行の設定を受け取る */
async function drivingForLateVehicle() {
  const late = await FakeVehicles.connect();
  try {
    return await late.waitForDriving((d) => d.retained);
  } finally {
    await late.close();
  }
}

// 「車両は、自律走行で 0.30 m/s を超えて走らない」は車両の側（edge_ai の agv_navigation/test/test_speed_limit.py）が確かめる。実機での確かめは残っている（@実機）
test('SETTINGS-064 「最高速度」が 0.40 から 0.30 m/s に変わったら、全車両に送る（あとからつながった車両も受け取る）', async () => {
  const kanri_a = await world.api.loginAs('ADMIN', 'kanri_a');
  expect(await valueOf(kanri_a, 'maxSpeed')).toBe('0.40');

  const res = await applyL3(kanri_a, 'maxSpeed', '最高速度', '0.40', '0.30');

  expect(res.status).toBe(200);
  expect(await valueOf(kanri_a, 'maxSpeed')).toBe('0.30');
  // 全車両に、最高速度は 0.30 m/s だと知らせる（障害物の距離は既定の 0.45 m のまま）
  expect(await world.vehicles.waitForDriving((d) => !d.retained && d.maxSpeed === 0.3)).toEqual({ maxSpeed: 0.3, obstacleDistance: 0.45, retained: false });
  expect(await drivingForLateVehicle()).toEqual({ maxSpeed: 0.3, obstacleDistance: 0.45, retained: true });
});

// 「車両は、障害物まで 0.60 m になったら、減速・停止を始める」は車両の側（edge_ai の agv_main/test/test_core.py）が確かめる。実機での確かめは残っている（@実機）
test('SETTINGS-108 「障害物検知で減速・停止を始める距離」が 0.45 から 0.60 m に変わったら、全車両に送る（あとからつながった車両も受け取る）', async () => {
  const kanri_a = await world.api.loginAs('ADMIN', 'kanri_a');
  expect(await valueOf(kanri_a, 'obstacle')).toBe('0.45');

  const res = await applyL3(kanri_a, 'obstacle', '障害物検知で減速・停止を始める距離', '0.45', '0.60');

  expect(res.status).toBe(200);
  expect(await world.vehicles.waitForDriving((d) => !d.retained && d.obstacleDistance === 0.6)).toEqual({ maxSpeed: 0.4, obstacleDistance: 0.6, retained: false });
  expect(await drivingForLateVehicle()).toEqual({ maxSpeed: 0.4, obstacleDistance: 0.6, retained: true });
});

test('走行に関係しない項目（バッテリー警告）が変わっても、走行の設定（最高速度・障害物の距離）は送り直さない', async () => {
  const kanri_a = await world.api.loginAs('ADMIN', 'kanri_a');
  const res = await kanri_a.post('/settings/direct', { key: 'battWarn', value: '35', signature: TEST_PASSWORD });
  expect(res.status).toBe(201);
  await world.flushCommands(await world.api.loginAs('OPERATOR'));
  expect(world.vehicles.drivings.filter((d) => !d.retained)).toEqual([]);
});

// =====================================================================
// SETTINGS-103 古い車両の記録を消す
// =====================================================================

test('SETTINGS-103 1日に1回、「ログの保存期間」を過ぎた車両の記録を消し、タスクと設定の申請の履歴は消さない', async () => {
  // 「今は 2026-12-04」の代わりに、今の時刻から数える（ログの保存期間は既定の 90 日）
  const daysAgo = (n: number) => new Date(Date.now() - n * 24 * 60 * 60 * 1000);
  const kanri = await world.api.loginAs('ADMIN', 'kanri_a');
  await givenVehicle({ id: 'AGV-01' });
  await givenVehicle({ id: 'AGV-02' });
  const log = (vehicleId: string, days: number) => ({ vehicleId, logLevel: LogLevel.INFO, message: `${days}日前`, timestamp: daysAgo(days) });
  // 91 日前に 3 件（そのうち 1 件は削除した車両 AGV-09 の分。記録は車両を削除しても残る：FLEET-066）、89 日前に 2 件
  await testDb().vehicleLog.createMany({ data: [log('AGV-01', 91), log('AGV-02', 91), log('AGV-09', 91), log('AGV-01', 89), log('AGV-02', 89)] });
  // 91 日前に終わったタスクと、91 日前の設定の申請
  await givenTask({ id: 'T-old', title: '部品運搬', assignedVehicleId: 'AGV-01', status: TaskStatus.COMPLETED });
  await testDb().task.update({ where: { id: 'T-old' }, data: { createdAt: daysAgo(92), completedAt: daysAgo(91) } });
  await testDb().taskHistory.create({ data: { taskId: 'T-old', status: TaskStatus.COMPLETED, timestamp: daysAgo(91) } });
  await testDb().settingChangeRequest.create({
    data: { settingKey: 'battWarn', settingLabel: 'バッテリー警告のしきい値', rank: 2, currentValue: '30', requestedValue: '35', reason: '前提の申請', status: 'REJECTED', requestedByUserId: kanri.user!.id, requestedByName: 'kanri_a', createdAt: daysAgo(91) },
  });

  // 1日に1回の、古い記録を消す見回り（中身）を走らせる
  const { fleetMonitoring } = await import('../../../src/main/fleetMonitoring');
  await fleetMonitoring.deleteOldLogs();

  const left = await testDb().vehicleLog.findMany({ orderBy: { id: 'asc' } });
  expect(left.map((l) => `${l.vehicleId} ${l.message}`)).toEqual(['AGV-01 89日前', 'AGV-02 89日前']);
  expect(await testDb().task.count({ where: { id: 'T-old' } })).toBe(1);
  expect(await testDb().taskHistory.count({ where: { taskId: 'T-old' } })).toBe(1);
  expect(await testDb().settingChangeRequest.count()).toBe(1);
});

// =====================================================================
// SETTINGS-119 画面で示せる地図に無い地図
// =====================================================================

test('SETTINGS-119 画面で示せる地図に無い地図（nai_map）を「使用する地図」にする申請は、運行管理システムが断り、値は変わらない', async () => {
  const kanri = await world.api.loginAs('ADMIN', 'kanri_a');

  // 「地図 nai_map はありません」と断られる
  expectError(await submit(kanri, 'map', 'nai_map'), 400, '地図 nai_map はありません');
  // 申請はできず、「使用する地図」は demo_map のまま
  expect(await testDb().settingChangeRequest.count()).toBe(0);
  expect(await valueOf(kanri, 'map')).toBe('demo_map');
});

// =====================================================================
// 稼働時間帯（SETTINGS-105・106）
// 運行管理システムの時計は止められないので、08:00〜18:00 の代わりに「今を含まない幅」（今の2時間後〜3時間後）を使う。
// 境目（始まりは中・終わりは外・日付をまたぐ幅）は、時計を渡せる単体テスト（packages/domain/src/settings/settings.test.ts）が確かめる
// =====================================================================

const hhmm = (d: Date) => `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;

/** 今を含まない稼働時間帯（今の2時間後〜3時間後）を入れて、その文（「HH:MM〜HH:MM」）を返す */
async function givenOutsideOperatingHours(): Promise<string> {
  const now = Date.now();
  const hours = `${hhmm(new Date(now + 2 * 60 * 60 * 1000))}〜${hhmm(new Date(now + 3 * 60 * 60 * 1000))}`;
  await givenSetting('ops.operating_hours', hours);
  return hours;
}

test.each([
  { 割り当て: '自動割り当てが走る', how: 'auto' as const },
  { 割り当て: 'オペレーターがタスクXを AGV-01 に手動で割り当てる', how: 'manual' as const },
])('SETTINGS-105 稼働時間帯の外では、$割り当て ときもタスクを割り当てない', async ({ how }) => {
  const hours = await givenOutsideOperatingHours();
  await givenSetting('dispatch.auto_enabled', 'ON');
  const vehicleId = `AGV-01-105-${how}`;
  const taskX = `X105-${how}`;
  await givenVehicle({ id: vehicleId, currentX: -3, currentY: -0.8, batteryLevel: 80 });
  await givenTask({ id: taskX, title: 'タスクX', startLocation: 'Dock-A', targetLocation: 'Dock-B' });
  const operator = await world.api.loginAs('OPERATOR');

  if (how === 'auto') {
    expect((await operator.post('/dispatch/auto/run', {})).status).toBeLessThan(300);
    // タスクXの待ちの理由は「稼働時間帯（HH:MM〜HH:MM）の外です」
    await eventually(async () => {
      const res = await operator.get<{ id: string; autoDispatchNote: string | null }[]>('/tasks');
      expect(res.body.find((t) => t.id === taskX)?.autoDispatchNote).toBe(`稼働時間帯（${hours}）の外です`);
    });
  } else {
    const res = await operator.post('/tasks/assign', { taskId: taskX, vehicleId });
    expectError(res, 409, `稼働時間帯（${hours}）の外なので割り当てできません`);
  }

  // タスクXは割り当て待ちのままで、車両に割り当ての命令は送られない
  expect(await testDb().task.findUniqueOrThrow({ where: { id: taskX } })).toMatchObject({ status: 'PENDING', assignedVehicleId: null });
  await world.flushCommands(operator);
  expect(world.vehicles.commandsFor(vehicleId).filter((c) => c.type === 'TASK_ASSIGN')).toEqual([]);
});

test('SETTINGS-106 稼働時間帯の外になっても、実行中のタスクは最後まで続け、手動操縦と緊急停止はいつでもできる', async () => {
  const vehicleId = 'AGV-01-106';
  const taskX = 'X106';
  await givenVehicle({ id: vehicleId, status: 'RUNNING' });
  await givenTask({ id: taskX, title: 'タスクX', startLocation: 'Dock-A', targetLocation: 'Dock-B', status: 'IN_PROGRESS', assignedVehicleId: vehicleId });
  await givenOutsideOperatingHours();

  // AGV-01 はタスクXを最後まで続ける（取り消しの命令は送られず、終わりの知らせを受け取る）
  await world.vehicles.taskProgress(vehicleId, { taskId: taskX, status: 'COMPLETED', phase: 'TO_TARGET', progress: 100, message: '' });
  await eventually(async () => expect((await testDb().task.findUniqueOrThrow({ where: { id: taskX } })).status).toBe('COMPLETED'));
  expect(world.vehicles.commandsFor(vehicleId).filter((c) => c.action === 'CANCEL_TASK')).toEqual([]);

  // オペレーターは手動操縦でき、だれでも緊急停止できる
  const operator = await world.api.loginAs('OPERATOR');
  const screen = await world.openScreen(operator);
  expect(await screen.emit('manual_drive_start', { vehicleId })).toEqual({ ok: true });
  expect(await screen.emit('manual_drive', { vehicleId, linear: 0.1, angular: 0 })).toEqual({ ok: true });
  await world.vehicles.waitForCommand(vehicleId, (c) => c.action === 'MANUAL_DRIVE' && c.linear === 0.1);
  expect(await screen.emit('manual_drive_end', { vehicleId })).toEqual({ ok: true });
  const viewer = await world.api.loginAs('VIEWER');
  expect(await (await world.openScreen(viewer)).emit('manual_emergency_stop', { vehicleId })).toEqual({ ok: true });
  await world.vehicles.waitForCommand(vehicleId, (c) => c.action === 'EMERGENCY_STOP');
});
