// 車両の登録・編集・削除・一覧、車両の記録の一覧、テスト用のオンライン切り替えの、今の動きを外から固定するテスト。
// シナリオ（spec/）の無いところだけ、ID は付けず「（今の動き）」の名前にする（FLEET-040・041 は vehicle-status.test.ts、
// vehicle-management.feature の @done のシナリオは vehicle-management.test.ts。FLEET-068 だけはここにある）。
// 外の窓口（HTTP の API・画面の Socket.IO・DB）だけを通す（docs/architecture.md の 16.1）
import { expect, test } from 'vitest';
import { LogLevel, TaskStatus, VehicleStatus } from '@prisma/client';
import { eventually, givenTask, givenVehicle, setupScenario, testDb } from '../../support';

const world = setupScenario();

const ERROR_ID = '車両IDは「AGV-数字2桁」の形にしてください（例: AGV-05）';
const ERROR_NAME = '表示名は1〜50文字で入力してください';
const ERROR_CAMERA = 'カメラの URL は http:// か https:// で始まる形にしてください';
const ERROR_FORBIDDEN = 'この操作を行う権限がありません';
const OFFLINE_AFTER_MS = 5000;

const vehicle = (id: string) => testDb().vehicle.findUnique({ where: { id } });

// ---- 登録 ----

test('（今の動き）車両の登録：ID を大文字にそろえ、カメラの URL も入れて、通信断で登録し、画面に知らせる', async () => {
  const admin = await world.api.loginAs('ADMIN');
  const screen = await world.openScreen(admin);
  const res = await admin.post<Record<string, unknown>>('/vehicles', { id: ' agv-12 ', name: ' 12号機 ', cameraUrl: 'http://cam.local/1', camera2Url: '' });
  expect(res.status).toBe(201);
  expect(res.body).toMatchObject({ id: 'AGV-12', name: '12号機', status: 'OFFLINE', cameraUrl: 'http://cam.local/1', camera2Url: null });
  await screen.waitForEvent('vehicles:changed');
});

test.each([
  ['ID の形が違う', { id: 'AGV-1', name: 'x' }, ERROR_ID],
  ['ID が無い', { name: 'x' }, ERROR_ID],
  ['表示名が空', { id: 'AGV-13', name: '  ' }, ERROR_NAME],
  ['表示名が長すぎる', { id: 'AGV-13', name: 'あ'.repeat(51) }, ERROR_NAME],
  ['カメラの URL の形が違う', { id: 'AGV-13', name: 'x', cameraUrl: 'ftp://x' }, ERROR_CAMERA],
  ['2つ目のカメラの URL が文字でない', { id: 'AGV-13', name: 'x', camera2Url: 3 }, ERROR_CAMERA],
])('（今の動き）車両の登録：%s なら 400', async (_label, body, error) => {
  const admin = await world.api.loginAs('ADMIN');
  expect(await admin.post('/vehicles', body)).toEqual({ status: 400, body: { error } });
  expect(await testDb().vehicle.count()).toBe(0);
});

test('（今の動き）車両の登録・編集・削除・テスト用の切り替えは、管理者だけ', async () => {
  await givenVehicle({ id: 'AGV-14' });
  const operator = await world.api.loginAs('OPERATOR');
  const forbidden = { status: 403, body: { error: ERROR_FORBIDDEN } };
  expect(await operator.post('/vehicles', { id: 'AGV-15', name: 'x' })).toEqual(forbidden);
  expect(await operator.patch('/vehicles/AGV-14', { name: 'x' })).toEqual(forbidden);
  expect(await operator.delete('/vehicles/AGV-14')).toEqual(forbidden);
  expect(await operator.post('/vehicles/AGV-14/test-online', { online: true })).toEqual(forbidden);
});

// ---- 一覧・1台 ----

test('（今の動き）車両の一覧は ID の順、1台はタスク（新しい順に10件）付きで返す', async () => {
  await givenVehicle({ id: 'AGV-17', name: '7号機' });
  await givenVehicle({ id: 'AGV-16', name: '6号機' });
  for (let i = 0; i < 12; i++) {
    await givenTask({ id: `T16-${String(i).padStart(2, '0')}`, assignedVehicleId: 'AGV-16', status: TaskStatus.COMPLETED, createdAt: new Date(Date.now() - (12 - i) * 1000) });
  }
  const viewer = await world.api.loginAs('VIEWER');
  const list = await viewer.get<{ id: string }[]>('/vehicles');
  expect(list.status).toBe(200);
  expect(list.body.map((v) => v.id)).toEqual(['AGV-16', 'AGV-17']);

  const one = await viewer.get<{ id: string; name: string; tasks: { id: string }[] }>('/vehicles/AGV-16');
  expect(one.status).toBe(200);
  expect(one.body.name).toBe('6号機');
  expect(one.body.tasks.map((t) => t.id)).toEqual(['T16-11', 'T16-10', 'T16-09', 'T16-08', 'T16-07', 'T16-06', 'T16-05', 'T16-04', 'T16-03', 'T16-02']);

  expect(await viewer.get('/vehicles/AGV-99')).toEqual({ status: 404, body: { error: '車両が見つかりません' } });
});

// ---- 編集 ----

test('（今の動き）車両の編集：表示名と、送られたカメラの URL だけを変え、画面に知らせる', async () => {
  await givenVehicle({ id: 'AGV-18', name: '旧名', cameraUrl: 'http://cam/1', camera2Url: 'http://cam/2' });
  const admin = await world.api.loginAs('ADMIN');
  const screen = await world.openScreen(admin);
  const res = await admin.patch<Record<string, unknown>>('/vehicles/AGV-18', { name: ' 新名 ', camera2Url: null });
  expect(res.status).toBe(200);
  expect(res.body).toMatchObject({ id: 'AGV-18', name: '新名', cameraUrl: 'http://cam/1', camera2Url: null });
  expect(await screen.waitForEvent('vehicle:update', (p: Record<string, unknown>) => p.id === 'AGV-18')).toEqual({
    id: 'AGV-18',
    name: '新名',
    cameraUrl: 'http://cam/1',
    camera2Url: null,
  });
});

test('（今の動き）車両の編集：形の違う値は 400（無い車両は FLEET-104）', async () => {
  await givenVehicle({ id: 'AGV-19', name: '名前' });
  const admin = await world.api.loginAs('ADMIN');
  expect(await admin.patch('/vehicles/AGV-19', { name: '' })).toEqual({ status: 400, body: { error: ERROR_NAME } });
  expect(await admin.patch('/vehicles/AGV-19', { name: 'x', cameraUrl: 'cam' })).toEqual({ status: 400, body: { error: ERROR_CAMERA } });
  expect((await vehicle('AGV-19'))?.name).toBe('名前');
});

// ---- 削除 ----

// 車両を削除したら記録を残し、画面に知らせることは FLEET-066（vehicle-management.test.ts）
test('（今の動き）車両の削除：無い車両は 404', async () => {
  const admin = await world.api.loginAs('ADMIN');
  expect(await admin.delete('/vehicles/AGV-97')).toEqual({ status: 404, body: { error: '車両が見つかりません' } });
});

// ---- テスト用のオンライン切り替え ----

// 「【テスト】1号機 をオンラインにしました」は端末の側で出す（frontend/src/shared/store/testOnline.test.ts）
test('FLEET-068 通信断の車両を手でつながっている扱いにすると、待機中にし、運行管理システムを再起動するまで、定期報告が無くても通信断にしない', async () => {
  const id = 'AGV-23';
  await givenVehicle({ id, name: '1号機', status: VehicleStatus.OFFLINE, lastHeartbeat: null });
  const admin = await world.api.loginAs('ADMIN', 'admin');
  const operator = await world.api.loginAs('OPERATOR');
  const screens = [await world.openScreen(admin), await world.openScreen(operator)];
  const before = new Date();
  const res = await admin.post<Record<string, unknown>>(`/vehicles/${id}/test-online`, { online: true });
  expect(res.status).toBe(200);
  expect(res.body).toMatchObject({ id, status: 'IDLE' });
  expect(new Date(res.body.lastHeartbeat as string).getTime()).toBeGreaterThanOrEqual(before.getTime() - 1000);
  const saved = await vehicle(id);
  expect(saved?.status).toBe(VehicleStatus.IDLE);
  expect(saved?.lastHeartbeat?.getTime()).toBeGreaterThanOrEqual(before.getTime() - 1000);
  for (const screen of screens) {
    expect(await screen.waitForEvent('vehicle:update', (p: Record<string, unknown>) => p.id === id)).toEqual({ id, status: 'IDLE' });
  }
  const logs = await testDb().vehicleLog.findMany({ where: { vehicleId: id } });
  expect(logs.map((l) => ({ level: l.logLevel, message: l.message }))).toEqual([
    { level: LogLevel.INFO, message: '【テスト】手動でオンラインにしました（操作: admin）' },
  ]);

  // 最後の定期報告を古くしても、見回りは通信断にしない（同じ条件のほかの車両が通信断になったことで、見回りが走ったと分かる）
  await testDb().vehicle.update({ where: { id }, data: { lastHeartbeat: new Date(Date.now() - OFFLINE_AFTER_MS * 2) } });
  await givenVehicle({ id: 'AGV-24', status: VehicleStatus.IDLE, lastHeartbeat: new Date(Date.now() - OFFLINE_AFTER_MS * 2) });
  await eventually(async () => expect((await vehicle('AGV-24'))?.status).toBe(VehicleStatus.OFFLINE));
  expect((await vehicle(id))?.status).toBe(VehicleStatus.IDLE);

  // オフラインに戻すと、通信断にし、見回りの対象にも戻す
  const off = await admin.post<Record<string, unknown>>(`/vehicles/${id}/test-online`, { online: false });
  expect(off.body).toMatchObject({ id, status: 'OFFLINE' });
  await testDb().vehicle.update({ where: { id }, data: { status: VehicleStatus.IDLE } });
  await eventually(async () => expect((await vehicle(id))?.status).toBe(VehicleStatus.OFFLINE));
});

test('（今の動き）テスト用の切り替え：無い車両は 404、online が真偽値でなければ 400（異常停止中は FLEET-069）', async () => {
  await givenVehicle({ id: 'AGV-26', status: VehicleStatus.ERROR });
  const admin = await world.api.loginAs('ADMIN');
  expect(await admin.post('/vehicles/AGV-96/test-online', { online: true })).toEqual({ status: 404, body: { error: '車両が見つかりません' } });
  expect(await admin.post('/vehicles/AGV-26/test-online', { online: 'yes' })).toEqual({ status: 400, body: { error: 'online は true / false で指定してください' } });
  expect((await vehicle('AGV-26'))?.status).toBe(VehicleStatus.ERROR);
});

// ---- 車両の記録の一覧 ----

test('（今の動き）車両の記録の一覧：絞り込み・新しい順・件数のヘッダー', async () => {
  await givenVehicle({ id: 'AGV-27' });
  await givenVehicle({ id: 'AGV-28' });
  const t0 = Date.parse('2026-12-01T00:00:00Z');
  const rows = [
    { vehicleId: 'AGV-27', logLevel: LogLevel.INFO, message: '待機に戻りました', timestamp: new Date(t0) },
    { vehicleId: 'AGV-27', logLevel: LogLevel.WARN, message: '電池が少ない', timestamp: new Date(t0 + 1000) },
    { vehicleId: 'AGV-27', logLevel: LogLevel.ERROR, message: '緊急停止: Obstacle', timestamp: new Date(t0 + 2000), details: { code: 'X' } },
    { vehicleId: 'AGV-28', logLevel: LogLevel.INFO, message: '別の車両', timestamp: new Date(t0 + 3000) },
  ];
  for (const r of rows) await testDb().vehicleLog.create({ data: r });
  const viewer = await world.api.loginAs('VIEWER');

  const all = await viewer.get<{ message: string }[]>('/logs');
  expect(all.status).toBe(200);
  expect(all.body.map((l) => l.message)).toEqual(['別の車両', '緊急停止: Obstacle', '電池が少ない', '待機に戻りました']);
  expect(all.body[1]).toEqual({
    id: expect.any(String),
    vehicleId: 'AGV-27',
    level: 'ERROR',
    message: '緊急停止: Obstacle',
    details: { code: 'X' },
    timestamp: new Date(t0 + 2000).toISOString(),
  });

  const filtered = await viewer.get<{ message: string }[]>(
    `/logs?vehicleId=AGV-27&level=info,ERROR&from=${new Date(t0).toISOString()}&to=${new Date(t0 + 2500).toISOString()}&q=obstacle`,
  );
  expect(filtered.body.map((l) => l.message)).toEqual(['緊急停止: Obstacle']);

  // 件数のヘッダー（ページ送り）
  const res = await fetch(`${world.api.baseUrl}/api/logs?limit=1&offset=1&vehicleId=AGV-27`, { headers: { Authorization: `Bearer ${viewer.token}` } });
  expect(res.headers.get('x-total-count')).toBe('3');
  expect(((await res.json()) as { message: string }[]).map((l) => l.message)).toEqual(['電池が少ない']);

  // limit は 1〜1000 にそろえる
  expect((await viewer.get<unknown[]>('/logs?limit=0')).body).toHaveLength(1);
});

test('FLEET-114 重さが知らない値・期間の始まりが日時として読めない頼みは断る', async () => {
  const viewer = await world.api.loginAs('VIEWER');
  expect(await viewer.get('/logs?level=DEBUG')).toEqual({ status: 400, body: { error: '重さは「お知らせ」「警告」「異常」のどれかです' } });
  expect(await viewer.get('/logs?from=yesterday')).toEqual({ status: 400, body: { error: '期間の日時が読めません' } });
});

test('FLEET-090 車両の記録を、車両・重さ・期間・文字で絞り込むと、合う記録だけを新しい順に示す', async () => {
  await givenVehicle({ id: 'AGV-01' });
  await givenVehicle({ id: 'AGV-02', name: '2号機' });
  const at = (s: string) => new Date(`${s}+09:00`);
  const records = [
    { vehicleId: 'AGV-01', logLevel: LogLevel.ERROR, timestamp: at('2026-12-03T11:00:00'), message: 'タスク [部品運搬] の自動割り当てに失敗しました' },
    { vehicleId: 'AGV-01', logLevel: LogLevel.ERROR, timestamp: at('2026-12-03T09:00:00'), message: 'タスク [空箱回収] の自動割り当てに失敗しました' },
    { vehicleId: 'AGV-01', logLevel: LogLevel.ERROR, timestamp: at('2026-12-02T10:00:00'), message: 'タスク [棚補充] の自動割り当てに失敗しました' },
    { vehicleId: 'AGV-01', logLevel: LogLevel.WARN, timestamp: at('2026-12-03T10:00:00'), message: 'タスク [部品運搬] を中止しました（操作: tanaka）' },
    { vehicleId: 'AGV-02', logLevel: LogLevel.ERROR, timestamp: at('2026-12-03T11:30:00'), message: 'タスク [部品運搬] の自動割り当てに失敗しました' },
  ];
  for (const data of records) await testDb().vehicleLog.create({ data });
  const yamada = await world.api.loginAs('VIEWER', 'yamada');

  // 今は 2026-12-03 12:00。期間「直近24時間」は、端末の側が始まりを 24 時間前にして頼む（frontend の Logs.test.tsx）
  const from = at('2026-12-02T12:00:00').toISOString();
  const res = await fetch(`${world.api.baseUrl}/api/logs?vehicleId=AGV-01&level=ERROR&from=${from}&q=${encodeURIComponent('自動割り当て')}`, {
    headers: { Authorization: `Bearer ${yamada.token}` },
  });

  expect(res.status).toBe(200);
  expect(((await res.json()) as { message: string; timestamp: string }[]).map((l) => ({ message: l.message, timestamp: l.timestamp }))).toEqual([
    { message: 'タスク [部品運搬] の自動割り当てに失敗しました', timestamp: at('2026-12-03T11:00:00').toISOString() },
    { message: 'タスク [空箱回収] の自動割り当てに失敗しました', timestamp: at('2026-12-03T09:00:00').toISOString() },
  ]);
  // 件数（端末は「2件」と示す）
  expect(res.headers.get('x-total-count')).toBe('2');
});

test('FLEET-112 車両の記録を文字で絞り込むときは、英字の大小を区別しない', async () => {
  await givenVehicle({ id: 'AGV-01' });
  const at = new Date('2026-12-03T10:00:00+09:00');
  await testDb().vehicleLog.create({ data: { vehicleId: 'AGV-01', logLevel: LogLevel.INFO, message: 'Dock-B へ移動を指示しました（操作: tanaka）', timestamp: at } });
  await testDb().vehicleLog.create({ data: { vehicleId: 'AGV-01', logLevel: LogLevel.INFO, message: 'Dock-A へ移動を指示しました（操作: tanaka）', timestamp: at } });
  const operator = await world.api.loginAs('OPERATOR');

  const res = await operator.get<{ vehicleId: string; message: string; timestamp: string }[]>('/logs?q=dock-b');

  expect(res.status).toBe(200);
  expect(res.body.map((l) => ({ vehicleId: l.vehicleId, message: l.message, timestamp: l.timestamp }))).toEqual([
    { vehicleId: 'AGV-01', message: 'Dock-B へ移動を指示しました（操作: tanaka）', timestamp: at.toISOString() },
  ]);
});

// FLEET-084 のうち、運行管理システムが経路を画面へ流し、保存しないところ。
// 車両の今の位置から地図に線を引くところは、画面のテスト（frontend/src/features/map/MapView.test.tsx）が確かめる
test('FLEET-084 車両から経路が届いたら、画面へ流すだけで、経路は保存されない', async () => {
  await givenVehicle({ id: 'AGV-01', currentX: -3, currentY: -0.8 });
  // 経路が届いても、車両の位置は変わらず、車両の記録も増えないことを見る（状態・通信の時刻は、経路と関係なく時間で変わるので見ない）
  const position = async () => testDb().vehicle.findUnique({ where: { id: 'AGV-01' }, select: { currentX: true, currentY: true, currentTheta: true, currentMapId: true } });
  const before = await position();
  const operator = await world.api.loginAs('OPERATOR');
  const screen = await world.openScreen(operator);

  await world.vehicles.publish('AGV-01', 'path', { points: [[-1.5, 0], [2.25, 1]], goal: { x: 2.25, y: 1 } });

  expect(await screen.waitForEvent('vehicle:path', (p: Record<string, unknown>) => p.id === 'AGV-01')).toEqual({
    id: 'AGV-01',
    points: [{ x: -1.5, y: 0 }, { x: 2.25, y: 1 }],
    goal: { x: 2.25, y: 1 },
  });
  // 経路のあとに、記録に残る知らせ（地図を切り替えられなかった）を送り、それが DB に書かれるのを待つ。
  // 経路を DB に書くなら、ここまでに書かれているはずなので、そのあとで位置と記録を見る
  await world.vehicles.publish('AGV-01', 'map', { state: 'LOCKED', mapId: 'warehouse_a', reason: 'タスク実行中のため切り替えられません' });
  await eventually(async () => expect(await testDb().vehicleLog.count({ where: { vehicleId: 'AGV-01' } })).toBe(1));
  expect(await position()).toEqual(before);
  expect((await testDb().vehicleLog.findMany({ where: { vehicleId: 'AGV-01' } })).map((l) => l.message)).toEqual(['地図: タスク実行中のため切り替えられません']);
});
