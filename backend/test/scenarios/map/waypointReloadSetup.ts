// waypoint-reload*.test.ts の共通の前提：管理者が直した地点を DB に入れ、DB の手前の門（test/support/dbGate.ts）を閉じたまま backend を立てる。
// 起動のときの地点の読み取りは失敗する。門を開けるのはテストの側。setupScenario は DB につながった backend を立てるので、使わない
import { afterAll, beforeAll } from 'vitest';
import { Api, FakeVehicles, givenSetting, resetDb, testDb } from '../../support';
import { closeTestDb } from '../../support/db';
import { startDbGate, type DbGate } from '../../support/dbGate';

export const WAREHOUSE = 'warehouse_a';
/** DB の版の番号 */
export const REVISION = 3;
/** 前に管理者が画面で直した Dock-A（地点のファイルでは x -11.93・y 20.47・向き 90 度） */
export const EDITED = { name: 'Dock-A', x: -11, y: 20, thetaDeg: 0, aliases: ['入荷口A'], charger: false };

export interface ClosedDbWorld {
  gate: DbGate;
  vehicles: FakeVehicles;
  api: Api;
}

export function setupBackendBeforeDb(): ClosedDbWorld {
  const world = {} as ClosedDbWorld;
  let stop: (() => Promise<void>) | undefined;

  beforeAll(async () => {
    await resetDb();
    await givenSetting('map.active', WAREHOUSE);
    await testDb().waypointMap.create({ data: { mapId: WAREHOUSE, revision: REVISION } });
    await testDb().waypoint.create({ data: { mapId: WAREHOUSE, seq: 0, ...EDITED } });
    world.vehicles = await FakeVehicles.connect();
    world.gate = await startDbGate();
    process.env.DATABASE_URL = world.gate.url; // backend を読み込む前に入れる
    const { startBackend, stopBackend } = await import('../../../src/main/server');
    const { httpServer, ready } = startBackend();
    stop = stopBackend;
    await ready; // 起動のときの読み取りは失敗して終わる
    await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
    world.api = new Api(`http://127.0.0.1:${(httpServer.address() as { port: number }).port}`);
  });

  afterAll(async () => {
    await stop?.();
    await world.gate?.stop();
    await world.vehicles?.close();
    await closeTestDb();
  });

  return world;
}
