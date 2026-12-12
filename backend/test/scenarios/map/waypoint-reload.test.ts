// spec/map/waypoint-editing.feature のうち、運行管理システムを DB より先に起動したとき（地点を起動時に読めなかったとき）。
// DB の手前に門（test/support/dbGate.ts）を置き、閉じたまま backend を立ててから開ける。
// setupScenario は DB につながった backend を立てるので、ここでは使わない
import { afterAll, beforeAll, expect, test } from 'vitest';
import { Api, eventually, FakeVehicles, givenSetting, resetDb, testDb } from '../../support';
import { closeTestDb } from '../../support/db';
import { startDbGate, type DbGate } from '../../support/dbGate';

const WAREHOUSE = 'warehouse_a';
/** 管理者が画面で直した Dock-A（地点のファイルとは位置が違う） */
const EDITED = { name: 'Dock-A', x: -11, y: 20, thetaDeg: 0, aliases: ['入荷口A'], charger: false };

let gate: DbGate;
let vehicles: FakeVehicles;
let api: Api;
let stop: () => Promise<void>;

beforeAll(async () => {
  await resetDb();
  await givenSetting('map.active', WAREHOUSE);
  await testDb().waypointMap.create({ data: { mapId: WAREHOUSE, revision: 3 } });
  await testDb().waypoint.create({ data: { mapId: WAREHOUSE, seq: 0, ...EDITED } });
  vehicles = await FakeVehicles.connect();
  gate = await startDbGate();
  process.env.DATABASE_URL = gate.url; // backend を読み込む前に入れる
  const { startBackend, stopBackend } = await import('../../../src/main/server');
  const { httpServer, ready } = startBackend();
  stop = stopBackend;
  await ready; // 起動時の読み取りは失敗して終わる
  await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
  api = new Api(`http://127.0.0.1:${(httpServer.address() as { port: number }).port}`);
  gate.open();
});

afterAll(async () => {
  await stop?.();
  await gate?.stop();
  await vehicles?.close();
  await closeTestDb();
});

// 直す前は落ちることを確かめるため test.fails にしてある。直したら test に戻す
test.fails('MAP-103 起動時に地点を読めなくても、DB につながったら、直した地点を使い、全車両に送る', async () => {
  const admin = await api.loginAs('ADMIN', 'kanri_a');
  await eventually(async () => expect((await admin.get(`/maps/${WAREHOUSE}/waypoints`)).body).toEqual({ mapId: WAREHOUSE, revision: 3, waypoints: [EDITED] }), 12_000);
  await vehicles.waitForWaypoints((l) => l.mapId === WAREHOUSE && l.revision === 3);
}, 20_000);
