// spec/map/waypoint-editing.feature の MAP-104：DB につながってすぐ、5 秒ごとの読み直しより先に、管理者が地点を見て直したとき。
// backend を DB より先に立てるところからやり直すので、MAP-103 とはファイルを分ける
import { expect, test } from 'vitest';
import { testDb } from '../../support';
import { EDITED, REVISION, setupBackendBeforeDb, WAREHOUSE } from './waypointReloadSetup';

const world = setupBackendBeforeDb();

test('MAP-104 運行管理システムの地点を読めるようになってすぐ、切り替わる前に管理者が地点を見て直しても、直した地点を見せ、直しを受け付ける', async () => {
  world.gate.open();
  const kanri_b = await world.api.loginAs('ADMIN', 'kanri_b');
  const shown = await kanri_b.get<{ revision: number; waypoints: unknown[] }>(`/maps/${WAREHOUSE}/waypoints`);
  expect(shown.body).toEqual({ mapId: WAREHOUSE, revision: REVISION, waypoints: [EDITED] });
  const moved = { ...EDITED, x: -11.5 };
  const res = await kanri_b.put(`/maps/${WAREHOUSE}/waypoints/Dock-A`, { revision: shown.body.revision, waypoint: moved });
  expect(res.status).toBe(200);
  const rows = await testDb().waypoint.findMany({ where: { mapId: WAREHOUSE } });
  expect(rows.map(({ name, x, y }) => ({ name, x, y }))).toEqual([{ name: 'Dock-A', x: -11.5, y: 20 }]);
}, 20_000);
