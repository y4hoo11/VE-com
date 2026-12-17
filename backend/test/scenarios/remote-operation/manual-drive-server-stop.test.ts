// 手動操縦を、運行管理システムが止める・断るシナリオ（spec/remote-operation/manual-drive.feature の REMOTE-064・076）。
// 外の窓口（画面の Socket.IO・MQTT・HTTP の API・DB）だけを通す（docs/architecture.md の 16.1）。
// 時間を待つもの（REMOTE-041・042）は、application の単体テスト（偽の時計）で確かめる（src/remote-operation/application/remoteOperation.test.ts）
import { expect, test } from 'vitest';
import { LogLevel, VehicleStatus } from '@prisma/client';
import { eventually, givenSetting, givenTask, givenVehicle, setupScenario, testDb } from '../../support';
import type { FakeVehicles } from '../../support/vehicles';

const world = setupScenario();

const logsOf = async (id: string) =>
  (await testDb().vehicleLog.findMany({ where: { vehicleId: id }, orderBy: { id: 'asc' } })).map((l) => ({ level: l.logLevel, message: l.message }));

test.each([
  ['通信断', 'off', (v: FakeVehicles, id: string) => v.publish(id, 'online', { online: false }), 'オフラインの車両は操縦できません'],
  [
    '異常停止中（車両が、原因の分からない異常停止を知らせた）',
    'estop',
    (v: FakeVehicles, id: string) => v.emergency(id, { reason: '原因不明' }),
    '異常中の車両は操縦できません。先に緊急状態を解除してください',
  ],
] as const)('REMOTE-064 操縦の途中で車両が %s になったら、運行管理システムはすぐ車両を止め、操縦を終えて理由を記録する', async (_label, key, become, reason) => {
  const id = `R064-${key}`;
  const other = `R064-other-${key}`;
  await givenVehicle({ id });
  const tanaka = await world.api.loginAs('OPERATOR', 'tanaka');
  const screen = await world.openScreen(tanaka);
  expect(await screen.emit('manual_drive_start', { vehicleId: id })).toEqual({ ok: true });
  // 自動割り当てが走ったことを見る印：割り当て待ちのタスクと、空いている別の車両を DB に置く（置いただけでは自動割り当ては走らない）
  await givenSetting('dispatch.auto_enabled', 'ON');
  await givenVehicle({ id: other });
  await givenTask({ id: `X-${id}`, title: 'タスクX', startLocation: 'Dock-A', targetLocation: 'Dock-B' });

  await become(world.vehicles, id);

  // 次の速さの指示を待たずに、止まる指示が送られる
  expect(await world.vehicles.waitForCommand(id, (c) => c.action === 'MANUAL_DRIVE')).toEqual({ action: 'MANUAL_DRIVE', linear: 0, angular: 0 });
  await eventually(async () =>
    expect(await logsOf(id)).toContainEqual({ level: LogLevel.INFO, message: `手動操縦を終了しました（${reason}・操作: tanaka）` }),
  );
  // 手動操縦中でなくなった（操縦中の利用者は、別の端末からログインできない）
  await world.api.loginAs('OPERATOR', 'tanaka');
  // 見回りを待たずに自動割り当てが走る（テストでは自動割り当ての見回りは 1 時間ごと。setupEnv.ts）
  await world.vehicles.waitForCommand(other, (c) => c.type === 'TASK_ASSIGN' && c.taskId === `X-${id}`);
});

test.each([
  ['地点 Dock-B への移動の途中', 'goto', { phase: 'GOTO', goal: 'Dock-B' }],
  ['ホームへ戻る途中', 'home', { phase: 'RETURN_HOME', goal: 'Home' }],
] as const)('REMOTE-076 地点へ移動・ホームへ戻るの途中の車両は、運行管理システムが手動操縦を断り、何も送らない（%s）', async (_label, key, move) => {
  const id = `R076-${key}`;
  await givenVehicle({ id });
  // PC1 の定期報告（タスクは無く、行き先がある）で、やりかけの移動があると分かる
  await world.vehicles.telemetry(id, { status: VehicleStatus.RUNNING, battery: 80, taskId: null, queued: 0, ...move });
  await eventually(async () => expect((await testDb().vehicle.findUnique({ where: { id } }))?.status).toBe(VehicleStatus.RUNNING));
  const logsBefore = await logsOf(id);

  const tanaka = await world.api.loginAs('OPERATOR', 'tanaka');
  const screen = await world.openScreen(tanaka);
  expect(await screen.emit('manual_drive_start', { vehicleId: id })).toEqual({ ok: false, error: '地点へ移動中は操縦できません' });

  // 手動操縦中にならない（操縦中の利用者は、別の端末からログインできない。ログインし直すと前の端末の鍵は使えなくなる）
  const again = await world.api.loginAs('OPERATOR', 'tanaka');
  // 何も送られない
  await world.flushCommands(again);
  expect(world.vehicles.commandsFor(id)).toEqual([]);
  // 記録は増えない
  expect(await logsOf(id)).toEqual(logsBefore);
});
