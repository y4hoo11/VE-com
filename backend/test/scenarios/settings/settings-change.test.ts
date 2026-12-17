// 設定を変えたときに、ほかのコンテキストへ伝わる動き（自動割り当てのやり直し・使う地図の配信）の今の動きを外から固定するテスト。
// 設定と承認は層に分けていないが、shared/mqttService.ts と dispatchTrigger.ts から外す呼び出しなので、ここで確かめる。
// シナリオ（spec/settings/）はまだ無いので、ID は付けず「（今の動き）」の名前にする
import { expect, test } from 'vitest';
import { FakeVehicles, givenTask, givenVehicle, setupScenario, TEST_PASSWORD } from '../../support';

const world = setupScenario();

test('（今の動き）設定を変えると、見回りを待たずに自動割り当てが走る', async () => {
  await givenVehicle({ id: 'P-kick' });
  await givenTask({ id: 'X-P-kick', title: 'タスクX', startLocation: 'Dock-A', targetLocation: 'Dock-B' });
  const admin = await world.api.loginAs('ADMIN');
  const screen = await world.openScreen(admin);
  const res = await admin.post('/settings/direct', { key: 'autoDispatch', value: 'ON', signature: TEST_PASSWORD });
  expect(res.status).toBe(201);
  await screen.waitForEvent('settings:changed');
  await screen.waitForEvent('change-requests:changed');
  await world.vehicles.waitForCommand('P-kick', (c) => c.type === 'TASK_ASSIGN' && c.taskId === 'X-P-kick');
});

test('（今の動き）使う地図を変えると、全車両に retain で配る', async () => {
  const admin = await world.api.loginAs('ADMIN');
  const res = await admin.post('/settings/direct', { key: 'map', value: 'warehouse_a', signature: TEST_PASSWORD });
  expect(res.status).toBe(201);
  expect(await world.vehicles.waitForMap((m) => m.mapId === 'warehouse_a')).toEqual({ mapId: 'warehouse_a', retained: false });
  // あとからつないだ車両にも届く（retain）
  const late = await FakeVehicles.connect();
  try {
    expect(await late.waitForMap(() => true)).toEqual({ mapId: 'warehouse_a', retained: true });
  } finally {
    await late.close();
  }
});
