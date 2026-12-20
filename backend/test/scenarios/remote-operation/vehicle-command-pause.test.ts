// spec/remote-operation/vehicle-commands.feature の REMOTE-072・073（一時停止が 10 分続いたら1回だけ警告する）のシナリオのテスト。
// 外の窓口（画面の Socket.IO・DB）だけを通す（docs/architecture.md の 16.1）。
// 10 分は待てないので、運行管理システムの時計（shared/outbound/systemClock.ts）を差し替えて進め、一時停止の見回りの中身
// （main/remoteOperation.ts の pauseWatch.check。本番は 1 秒ごとに走る）を走らせる。時計を進めるのは見回りを走らせる間だけにする
// （ほかの見回り、たとえば通信断の検知が、進めた時計で車両を通信断にしないように）。
// 9 分 59 秒・10 分の境目は、時計を偽物にした単体テスト（src/remote-operation/application/pauseWatch.test.ts）が確かめる
import { afterEach, expect, test, vi } from 'vitest';
import { LogLevel, TaskStatus, VehicleStatus } from '@prisma/client';
import { givenTask, givenVehicle, setupScenario, testDb } from '../../support';
import { systemClock } from '../../../src/shared/outbound/systemClock';

const world = setupScenario();

const MINUTE_MS = 60 * 1000;

afterEach(() => {
  vi.restoreAllMocks();
});

/** 運行管理システムの時計を、今から minutes 分進めた時刻にして、一時停止の見回りを走らせる */
async function runPauseWatchAfter(minutes: number) {
  const { remoteOperation } = await import('../../../src/main/remoteOperation');
  const spy = vi.spyOn(systemClock, 'now').mockImplementation(() => new Date(Date.now() + minutes * MINUTE_MS));
  try {
    await remoteOperation.pauseWatch.check();
  } finally {
    spy.mockRestore();
  }
}

const warningsOf = async (id: string, message: string) => testDb().vehicleLog.findMany({ where: { vehicleId: id, message } });

/** AGV-01（表示名「1号機」）がタスクXを実行中で、「tanaka」が一時停止を送った */
async function givenPaused(id: string) {
  await givenVehicle({ id, name: '1号機', status: VehicleStatus.RUNNING });
  await givenTask({ id: `X-${id}`, title: 'タスクX', status: TaskStatus.IN_PROGRESS, assignedVehicleId: id, startedAt: new Date() });
  const tanaka = await world.openScreen(await world.api.loginAs('OPERATOR', 'tanaka'));
  expect(await tanaka.emit('vehicle_command', { vehicleId: id, type: 'PAUSE' })).toEqual({ ok: true });
  await world.vehicles.waitForCommand(id, (c) => c.action === 'PAUSE');
  return tanaka;
}

type Notice = { key: string; level: string; text: string; vehicleId: string | null; always: boolean };

test('REMOTE-072 一時停止を送ってから 10 分たっても再開を送っていなければ、運行管理システムは1回だけ警告を記録し、オペレーターと管理者に知らせる', async () => {
  const id = 'R072';
  const tanaka = await givenPaused(id);
  const admin = await world.openScreen(await world.api.loginAs('ADMIN'));
  const viewer = await world.openScreen(await world.api.loginAs('VIEWER'));
  const message = '1号機 は一時停止が 10 分続いています';

  // When 再開を送らないまま 10 分たつ
  await runPauseWatchAfter(10);

  // Then AGV-01 の記録に、警告として「1号機 は一時停止が 10 分続いています」が残る
  expect((await warningsOf(id, message)).map((l) => l.logLevel)).toEqual([LogLevel.WARN]);
  // And 運行管理システムを開いているオペレーターと管理者に「1号機 は一時停止が 10 分続いています」と知らせる（ベルに「警告」として出す）
  for (const s of [tanaka, admin]) {
    expect(await s.waitForEvent<Notice>('notice:new', (n) => n.vehicleId === id)).toMatchObject({ level: 'WARN', text: message, always: false });
  }
  // 閲覧者には知らせない（記録が増えたことは届く）
  await viewer.waitForEvent('log:new', (p: { message?: string }) => p.message === message);
  expect(viewer.eventsNamed('notice:new')).toEqual([]);

  // And そのあと再開を送らないまま 60 分たっても、同じ警告は増えない
  await runPauseWatchAfter(70);
  expect(await warningsOf(id, message)).toHaveLength(1);
  expect(tanaka.eventsNamed('notice:new')).toHaveLength(1);
});

test('REMOTE-073 一時停止を送ってから 10 分たつ前に再開を送ったら、一時停止の警告は出さない', async () => {
  const id = 'R073';
  const tanaka = await givenPaused(id);

  // When 9 分たったところで「tanaka」が AGV-01 に「再開」を送り、そのあと 10 分たつ
  await runPauseWatchAfter(9);
  expect(await tanaka.emit('vehicle_command', { vehicleId: id, type: 'RESUME' })).toEqual({ ok: true });
  await runPauseWatchAfter(19);

  // Then AGV-01 の記録に「1号機 は一時停止が 10 分続いています」は残らない
  expect(await warningsOf(id, '1号機 は一時停止が 10 分続いています')).toEqual([]);
  expect(tanaka.eventsNamed('notice:new')).toEqual([]);
});
