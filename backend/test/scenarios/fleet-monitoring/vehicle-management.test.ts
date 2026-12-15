// spec/fleet-monitoring/vehicle-management.feature のシナリオのテスト（運行管理システムの側で確かめるもの）。
// 外の窓口（HTTP の API・画面の Socket.IO・DB）だけを通す（docs/architecture.md の 16.1）。
// 車両の ID はテストごとに変える（シナリオの AGV-01 の代わり。前のテストの遅れて届いた知らせを拾わないように）
import { expect, test } from 'vitest';
import { LogLevel, TaskStatus, VehicleStatus } from '@prisma/client';
import { givenTask, givenVehicle, setupScenario, testDb } from '../../support';

const world = setupScenario();

const savedVehicle = (id: string) => testDb().vehicle.findUniqueOrThrow({ where: { id } });
const logsOf = (id: string) => testDb().vehicleLog.findMany({ where: { vehicleId: id }, orderBy: { timestamp: 'asc' } });

test('FLEET-064 表示名を変えると保存し、開いているすべての画面の表示名が変わる', async () => {
  const id = 'AGV-64';
  await givenVehicle({ id, name: '1号機' });
  const admin = await world.api.loginAs('ADMIN', 'admin');
  const operator = await world.api.loginAs('OPERATOR');
  const screens = [await world.openScreen(admin), await world.openScreen(operator)];

  const res = await admin.patch<Record<string, unknown>>(`/vehicles/${id}`, { name: '北棟1号機' });

  expect(res.status).toBe(200);
  expect((await savedVehicle(id)).name).toBe('北棟1号機');
  for (const screen of screens) {
    await screen.waitForEvent<Record<string, unknown>>('vehicle:update', (p) => p.id === id && p.name === '北棟1号機');
  }
  // 「北棟1号機 を保存しました」は端末の側で出す（frontend/src/shared/store/vehicleSave.test.ts）
});

test('FLEET-104 登録されていない車両を変更しようとしたら、「車両が見つかりません」と断る', async () => {
  const id = 'AGV-09';
  const admin = await world.api.loginAs('ADMIN', 'admin');

  expect(await admin.patch(`/vehicles/${id}`, { name: '9号機' })).toEqual({ status: 404, body: { error: '車両が見つかりません' } });
  expect(await testDb().vehicle.findUnique({ where: { id } })).toBeNull();
});

test('FLEET-105 変更の頼みにカメラの映像の場所が入っていなければ、カメラの映像の場所は変えない', async () => {
  const id = 'AGV-65';
  const cameraUrl = 'http://agv-pi.local:8090/stream.mjpg';
  await givenVehicle({ id, name: '1号機', cameraUrl });
  const admin = await world.api.loginAs('ADMIN', 'admin');

  const res = await admin.patch(`/vehicles/${id}`, { name: '北棟1号機' });

  expect(res.status).toBe(200);
  const saved = await savedVehicle(id);
  expect(saved.name).toBe('北棟1号機');
  expect(saved.cameraUrl).toBe(cameraUrl);
});

test.each([
  ['割り当て済み', TaskStatus.ASSIGNED, 'AGV-66'],
  ['実行中', TaskStatus.IN_PROGRESS, 'AGV-67'],
])('FLEET-065 %s のタスクを担当している車両を削除しようとしたら、断り、車両を残す', async (_label, status, id) => {
  await givenVehicle({ id });
  await givenTask({ id: `T-${id}`, title: '部品運搬', assignedVehicleId: id, status });
  await testDb().vehicleLog.create({ data: { vehicleId: id, logLevel: LogLevel.INFO, message: '記録' } });
  const admin = await world.api.loginAs('ADMIN', 'admin');

  expect(await admin.delete(`/vehicles/${id}`)).toEqual({
    status: 409,
    body: { error: '割り当て済み・実行中のタスクがあるため削除できません。先にタスクを中止してください' },
  });
  expect(await testDb().vehicle.findUnique({ where: { id } })).not.toBeNull();
  expect(await testDb().vehicleLog.count({ where: { vehicleId: id } })).toBe(1);
});

test('FLEET-066 タスクを担当していない車両を削除すると、登録されている車両から消し、その車両の記録と、担当したタスクの担当車両は残す', async () => {
  const id = 'AGV-66';
  await givenVehicle({ id });
  await givenTask({ id: `T-${id}`, title: '部品運搬', assignedVehicleId: id, status: TaskStatus.COMPLETED });
  await testDb().vehicleLog.createMany({ data: Array.from({ length: 10 }, (_, i) => ({ vehicleId: id, logLevel: LogLevel.INFO, message: `記録${i + 1}` })) });
  const admin = await world.api.loginAs('ADMIN', 'admin');
  const operator = await world.api.loginAs('OPERATOR');
  const screens = [await world.openScreen(admin), await world.openScreen(operator)];

  const res = await admin.delete(`/vehicles/${id}`);

  expect(res.status).toBe(200);
  expect(await testDb().vehicle.findUnique({ where: { id } })).toBeNull();
  // 記録 10 件は残り、車両の記録を調べると示される
  const logs = await admin.get<unknown[]>(`/logs?vehicleId=${id}&limit=100`);
  expect(logs.status).toBe(200);
  expect(logs.body).toHaveLength(10);
  // 担当したタスクの担当車両は AGV-66 のまま
  const task = await admin.get<{ assignedVehicleId: string | null }>(`/tasks/T-${id}`);
  expect(task.body.assignedVehicleId).toBe(id);
  for (const screen of screens) await screen.waitForEvent('vehicles:changed');
});

test('FLEET-107 作業中の車両を手でつながっている扱いにしても、状態は作業中のままにする', async () => {
  const id = 'AGV-68';
  await givenVehicle({ id, status: VehicleStatus.RUNNING });
  const admin = await world.api.loginAs('ADMIN', 'admin');

  const res = await admin.post<Record<string, unknown>>(`/vehicles/${id}/test-online`, { online: true });

  expect(res.status).toBe(200);
  expect(res.body).toMatchObject({ id, status: 'RUNNING' });
  expect((await savedVehicle(id)).status).toBe(VehicleStatus.RUNNING);
  expect((await logsOf(id)).map((l) => ({ level: l.logLevel, message: l.message }))).toEqual([
    { level: LogLevel.INFO, message: '【テスト】手動でオンラインにしました（操作: admin）' },
  ]);
});

test('FLEET-108 手でつながっている扱いにした車両を手で通信断にすると、通信断にする', async () => {
  const id = 'AGV-69';
  await givenVehicle({ id, status: VehicleStatus.OFFLINE, lastHeartbeat: null });
  const admin = await world.api.loginAs('ADMIN', 'admin');
  expect((await admin.post(`/vehicles/${id}/test-online`, { online: true })).status).toBe(200);
  expect((await savedVehicle(id)).status).toBe(VehicleStatus.IDLE);
  const operator = await world.api.loginAs('OPERATOR');
  const screens = [await world.openScreen(admin), await world.openScreen(operator)];

  const res = await admin.post(`/vehicles/${id}/test-online`, { online: false });

  expect(res.status).toBe(200);
  expect((await savedVehicle(id)).status).toBe(VehicleStatus.OFFLINE);
  // 2件の記録は同じミリ秒に書かれることがあり、時刻の順では並びが決まらないので、中身だけを比べる
  expect((await logsOf(id)).map((l) => ({ level: l.logLevel, message: l.message }))).toEqual(
    expect.arrayContaining([
      { level: LogLevel.INFO, message: '【テスト】手動でオンラインにしました（操作: admin）' },
      { level: LogLevel.INFO, message: '【テスト】手動でオフラインにしました（操作: admin）' },
    ]),
  );
  expect(await logsOf(id)).toHaveLength(2);
  for (const screen of screens) {
    await screen.waitForEvent<Record<string, unknown>>('vehicle:update', (p) => p.id === id && p.status === 'OFFLINE');
  }
});

test.each([
  ['つながっている扱い', true, 'AGV-70'],
  ['通信断', false, 'AGV-71'],
])('FLEET-069 異常停止中の車両を手で%sにしようとしたら、断り、異常停止中のままにする', async (_label, online, id) => {
  await givenVehicle({ id, status: VehicleStatus.ERROR });
  const admin = await world.api.loginAs('ADMIN', 'admin');

  expect(await admin.post(`/vehicles/${id}/test-online`, { online })).toEqual({
    status: 409,
    body: { error: '異常中の車両は切り替えられません。先に緊急状態を解除してください' },
  });
  expect((await savedVehicle(id)).status).toBe(VehicleStatus.ERROR);
  expect(await logsOf(id)).toEqual([]);
});

const CAMERA_REFUSAL = 'カメラの映像の場所は http:// か https:// で始まる形にしてください';
const NAME_REFUSAL = '表示名は1〜50文字で入力してください';

test.each([
  ['表示名が空', { name: '' }, NAME_REFUSAL, 'AGV-74'],
  ['表示名が空白3文字「   」', { name: '   ' }, NAME_REFUSAL, 'AGV-75'],
  ['表示名が51文字', { name: 'あ'.repeat(51) }, NAME_REFUSAL, 'AGV-76'],
  ['1つ目のカメラの映像の場所が「camera.local」', { name: '5号機', cameraUrl: 'camera.local' }, CAMERA_REFUSAL, 'AGV-77'],
  ['2つ目のカメラの映像の場所が「http://」で始まる301文字', { name: '5号機', camera2Url: 'http://' + 'a'.repeat(294) }, CAMERA_REFUSAL, 'AGV-78'],
])('FLEET-062 %s なら、断り、登録しない', async (_label, input, refusal, id) => {
  const admin = await world.api.loginAs('ADMIN', 'admin');

  expect(await admin.post('/vehicles', { id, ...input })).toEqual({ status: 400, body: { error: refusal } });
  expect(await testDb().vehicle.findUnique({ where: { id } })).toBeNull();
});

test.each([
  ['表示名を入れず、1つ目のカメラの映像の場所だけを「http://agv-pi.local:8090/stream.mjpg」', { cameraUrl: 'http://agv-pi.local:8090/stream.mjpg' }, NAME_REFUSAL, 'AGV-72'],
  ['表示名「北棟1号機」、1つ目のカメラの映像の場所「camera.local」', { name: '北棟1号機', cameraUrl: 'camera.local' }, CAMERA_REFUSAL, 'AGV-73'],
])('FLEET-103 %s で変更する頼みは断り、何も変えない', async (_label, input, refusal, id) => {
  await givenVehicle({ id, name: '1号機' });
  const admin = await world.api.loginAs('ADMIN', 'admin');

  expect(await admin.patch(`/vehicles/${id}`, input)).toEqual({ status: 400, body: { error: refusal } });
  const saved = await savedVehicle(id);
  expect(saved.name).toBe('1号機');
  expect(saved.cameraUrl).toBeNull();
});
