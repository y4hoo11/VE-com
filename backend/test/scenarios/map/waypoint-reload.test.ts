// spec/map/waypoint-editing.feature の MAP-103：運行管理システムを DB より先に起動したとき（起動のときに地点を読めなかったとき）。
// 読み直しとほぼ同時に直したとき（MAP-105）は、時機を作れないので単体テスト（src/map/application/waypointEditing.test.ts）
import { expect, test } from 'vitest';
import { EDITED, REVISION, setupBackendBeforeDb, WAREHOUSE } from './waypointReloadSetup';

const world = setupBackendBeforeDb();

test('MAP-103 起動したときに運行管理システムの地点を読めなければ、読めるようになってから 5 秒以内に、管理者が直した地点に切り替え、全車両に送る', async () => {
  world.gate.open();
  const opened = Date.now();
  const sent = await world.vehicles.waitForWaypoints((l) => l.mapId === WAREHOUSE && l.revision === REVISION, 10_000);
  // 読み直しは 5 秒ごと。DB につなぎ直す分の余裕を 1 秒みる
  expect(Date.now() - opened).toBeLessThan(6000);
  expect(sent.waypoints).toEqual([{ name: 'Dock-A', x: -11, y: 20, theta_deg: 0, aliases: ['入荷口A'], charger: false }]);
  const admin = await world.api.loginAs('ADMIN', 'kanri_a');
  expect((await admin.get(`/maps/${WAREHOUSE}/waypoints`)).body).toEqual({ mapId: WAREHOUSE, revision: REVISION, waypoints: [EDITED] });
}, 20_000);
