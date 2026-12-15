// spec/map/marker-editing.feature のシナリオ（docs/architecture.md の 16.1）。地図は本物の warehouse_a・demo_map のファイルを読む。
// 画面だけが決めること（MAP-065・067 の消す前の確かめ、直した人を除いて知らせを出すこと）は、frontend のテストが確かめる。
// MAP-078（新しい地図）は、本物の地図のファイルを足せないので、application の単体テスト（src/map/application/markerEditing.test.ts）で確かめる。
// MAP-075・076（車両が受け取って補正に使う）は @実機。車両の側の決まりは edge_ai の agv_vision/test が確かめる
import { readFileSync } from 'fs';
import path from 'path';
import { expect, test } from 'vitest';
import { parse } from 'yaml';
import { markerBottomHeightM, markerCenterHeightM } from '@ve-con/domain';
import { FakeVehicles, givenSetting, setupScenario, testDb, type ApiClient } from '../../support';

const world = setupScenario();

const WAREHOUSE = 'warehouse_a';
const FORBIDDEN = 'この操作を行う権限がありません';

/** Background: warehouse_a のマーカーの位置は、マーカー 0（壁・x -13.5・y 1.0・下辺の高さ 0.05 m・向き 90 度）の1つ（版は 1）。
 *  運行管理システムとは中心の高さ（下辺の高さ + 0.125 m）でやりとりし、車両にも中心の高さを送る */
type Marker = { id: number; mount: string; x: number; y: number; heightM: number | null; yawDeg: number };
const BOTTOM_005 = markerCenterHeightM(0.05);
const MARKER_0: Marker = { id: 0, mount: 'wall', x: -13.5, y: 1.0, heightM: BOTTOM_005, yawDeg: 90 };
const MARKER_1: Marker = { id: 1, mount: 'wall', x: -13.5, y: 13.5, heightM: BOTTOM_005, yawDeg: 180 };
const BACKGROUND_REVISION = 1;

async function givenMarkers(mapId: string, revision: number, markers: Marker[]) {
  await testDb().markerMap.create({ data: { mapId, revision } });
  for (const m of markers) {
    await testDb().markerPosition.create({ data: { mapId, markerId: m.id, mount: m.mount, x: m.x, y: m.y, heightM: m.heightM, yawDeg: m.yawDeg } });
  }
}

async function background() {
  await givenMarkers(WAREHOUSE, BACKGROUND_REVISION, [MARKER_0]);
  return {
    kanri_a: await world.api.loginAs('ADMIN', 'kanri_a'),
    kanri_b: await world.api.loginAs('ADMIN', 'kanri_b'),
    ope_a: await world.api.loginAs('OPERATOR', 'ope_a'),
    etsuran: await world.api.loginAs('VIEWER', 'etsuran'),
  };
}

const rows = (mapId: string) => testDb().markerPosition.findMany({ where: { mapId }, orderBy: { markerId: 'asc' } });
const changes = () => testDb().markerChange.findMany({ orderBy: { createdAt: 'asc' } });
const toRow = (mapId: string, m: Marker) => ({ mapId, markerId: m.id, mount: m.mount, x: m.x, y: m.y, heightM: m.heightM, yawDeg: m.yawDeg });

/** backend が送ったものが全部届いてから、その地図のマーカーの位置の一覧が送られていないことを確かめる */
async function expectNoMarkersSent(operator: ApiClient, mapId: string) {
  await world.flushCommands(operator);
  expect(world.vehicles.markerLists.filter((l) => l.mapId === mapId && !l.retained)).toEqual([]);
}

test('MAP-062 管理者が壁に貼ったマーカーを足したら、マーカーの位置を書き、記録に残し、全員の画面に知らせ、全車両に送る', async () => {
  const p = await background();
  const opeScreen = await world.openScreen(p.ope_a);
  const res = await p.kanri_a.post(`/maps/${WAREHOUSE}/markers`, { revision: BACKGROUND_REVISION, marker: MARKER_1 });
  expect(res.status).toBe(201);
  expect(res.body).toEqual({ mapId: WAREHOUSE, revision: 2, markers: [MARKER_0, MARKER_1] });
  expect(await rows(WAREHOUSE)).toEqual([toRow(WAREHOUSE, MARKER_0), toRow(WAREHOUSE, MARKER_1)]);
  expect(await changes()).toMatchObject([{ mapId: WAREHOUSE, markerId: 1, action: 'ADD', before: null, after: MARKER_1, changedByUserId: p.kanri_a.user!.id, changedByName: 'kanri_a' }]);
  expect(await opeScreen.waitForEvent('markers:changed')).toEqual({ mapId: WAREHOUSE, action: 'ADD', markerId: 1, revision: 2, byUserId: p.kanri_a.user!.id, byName: 'kanri_a' });
  const sent = await world.vehicles.waitForMarkers((l) => l.mapId === WAREHOUSE && l.revision === 2);
  expect(sent.markers).toEqual([
    { id: 0, mount: 'wall', x: -13.5, y: 1.0, z: 0.175, facing_deg: 90 },
    { id: 1, mount: 'wall', x: -13.5, y: 13.5, z: 0.175, facing_deg: 180 },
  ]);
});

test('MAP-063 管理者が床に貼ったマーカーを足したら、高さを持たせず、上辺の向きを書く', async () => {
  const p = await background();
  const floor = { id: 2, mount: 'floor', x: -13.0, y: 8.0, heightM: null, yawDeg: 0 };
  const res = await p.kanri_a.post(`/maps/${WAREHOUSE}/markers`, { revision: BACKGROUND_REVISION, marker: { ...floor, heightM: 0.5 } });
  expect(res.status).toBe(201);
  expect((await rows(WAREHOUSE))[1]).toEqual({ mapId: WAREHOUSE, markerId: 2, mount: 'floor', x: -13.0, y: 8.0, heightM: null, yawDeg: 0 });
  const sent = await world.vehicles.waitForMarkers((l) => l.mapId === WAREHOUSE && l.revision === 2);
  expect(sent.markers[1]).toEqual({ id: 2, mount: 'floor', x: -13.0, y: 8.0, rotation_deg: 0 });
});

test.each([
  { what: '位置', change: { x: -13.5, y: 15.5 } },
  { what: '下辺の高さ', change: { heightM: markerCenterHeightM(0.2) } },
  { what: '向き', change: { yawDeg: 120 } },
  { what: '貼り方', change: { mount: 'floor', heightM: null, yawDeg: 90 } },
])('MAP-064 管理者がマーカー 0 の$whatを直したら、マーカーの位置を書き換え、前と後の中身を記録に残し、全車両に送る', async ({ change }) => {
  const p = await background();
  const after = { ...MARKER_0, ...change };
  const opeScreen = await world.openScreen(p.ope_a);
  const res = await p.kanri_a.put(`/maps/${WAREHOUSE}/markers/0`, { revision: BACKGROUND_REVISION, marker: after });
  expect(res.status).toBe(200);
  expect(await rows(WAREHOUSE)).toEqual([toRow(WAREHOUSE, after)]);
  expect(await changes()).toMatchObject([{ action: 'UPDATE', markerId: 0, before: MARKER_0, after, changedByName: 'kanri_a' }]);
  await opeScreen.waitForEvent('markers:changed', (e: { action: string }) => e.action === 'UPDATE');
  await world.vehicles.waitForMarkers((l) => l.mapId === WAREHOUSE && l.revision === 2);
});

test('MAP-066 管理者が消すと答えたら、マーカーの位置を消し、記録に残し、全員の画面に知らせ、全車両に空の一覧を送る', async () => {
  const p = await background();
  const opeScreen = await world.openScreen(p.ope_a);
  const res = await p.kanri_a.delete(`/maps/${WAREHOUSE}/markers/0?revision=${BACKGROUND_REVISION}`);
  expect(res.status).toBe(200);
  expect(await rows(WAREHOUSE)).toEqual([]);
  expect(await changes()).toMatchObject([{ action: 'DELETE', markerId: 0, before: MARKER_0, after: null, changedByName: 'kanri_a' }]);
  await opeScreen.waitForEvent('markers:changed', (e: { action: string }) => e.action === 'DELETE');
  expect((await world.vehicles.waitForMarkers((l) => l.mapId === WAREHOUSE && l.revision === 2)).markers).toEqual([]);
});

test('MAP-068 管理者は使用していない地図（demo_map）のマーカーの位置も足せて、全車両に送るが、使用する地図は変わらない', async () => {
  const p = await background();
  await givenSetting('map.active', WAREHOUSE);
  const demo = { id: 0, mount: 'wall', x: -2.25, y: 1.0, heightM: BOTTOM_005, yawDeg: -90 };
  const res = await p.kanri_a.post('/maps/demo_map/markers', { revision: 0, marker: demo });
  expect(res.status).toBe(201);
  expect(await rows('demo_map')).toEqual([toRow('demo_map', demo)]);
  await world.vehicles.waitForMarkers((l) => l.mapId === 'demo_map' && l.revision === 1);
  expect((await p.kanri_a.get<{ values: Record<string, string> }>('/settings')).body.values.map).toBe(WAREHOUSE);
  expect(await rows(WAREHOUSE)).toEqual([toRow(WAREHOUSE, MARKER_0)]);
});

test.each([
  { what: '番号が 0〜49 の外', marker: { ...MARKER_1, id: 50 }, status: 400, error: 'マーカーの番号は 0〜49 の整数で入力してください' },
  { what: '番号が整数でない', marker: { ...MARKER_1, id: 1.5 }, status: 400, error: 'マーカーの番号は 0〜49 の整数で入力してください' },
  { what: '番号が同じ地図のほかのマーカーと同じ', marker: { ...MARKER_1, id: 0 }, status: 409, error: 'マーカー 0 は、この地図にすでにあります' },
  { what: '位置が地図の外', marker: { ...MARKER_1, x: 500.0 }, status: 400, error: 'マーカーの位置が地図の外です' },
  { what: '壁から 0.3 m より離れている', marker: { ...MARKER_1, x: -13.0, y: 8.0 }, status: 400, error: '壁に貼るマーカーは、地図の壁から 0.3 m 以内に置いてください' },
  { what: '下辺の高さが 0.05 m より低い', marker: { ...MARKER_1, heightM: markerCenterHeightM(0.04) }, status: 400, error: '下辺の高さは 0.05〜1.875 m の範囲で入力してください' },
  { what: '下辺の高さが 1.875 m より高い', marker: { ...MARKER_1, heightM: markerCenterHeightM(1.9) }, status: 400, error: '下辺の高さは 0.05〜1.875 m の範囲で入力してください' },
  { what: '向きを決めていない', marker: { ...MARKER_1, yawDeg: undefined }, status: 400, error: '向きは -180〜180 度の範囲で入力してください' },
  { what: '向きが -180〜180 度の外', marker: { ...MARKER_1, yawDeg: 270 }, status: 400, error: '向きは -180〜180 度の範囲で入力してください' },
])('MAP-069 足すマーカーの$whatなら、「$error」と断り、マーカーの位置は何も変わらない', async ({ marker, status, error }) => {
  const p = await background();
  const res = await p.kanri_a.post(`/maps/${WAREHOUSE}/markers`, { revision: BACKGROUND_REVISION, marker });
  expect(res).toEqual({ status, body: { error } });
  expect(await rows(WAREHOUSE)).toEqual([toRow(WAREHOUSE, MARKER_0)]);
  expect(await changes()).toEqual([]);
  await expectNoMarkersSent(p.ope_a, WAREHOUSE);
});

test('MAP-070 ほかの地図にあるマーカーと同じ番号でも、地図が違えば受け付ける', async () => {
  const p = await background();
  const res = await p.kanri_a.post('/maps/demo_map/markers', { revision: 0, marker: { id: 0, mount: 'wall', x: -2.25, y: 1.0, heightM: BOTTOM_005, yawDeg: -90 } });
  expect(res.status).toBe(201);
  expect(await rows(WAREHOUSE)).toEqual([toRow(WAREHOUSE, MARKER_0)]);
});

test.each([
  { who: 'ope_a', op: '足す' },
  { who: 'ope_a', op: '直す' },
  { who: 'ope_a', op: '消す' },
  { who: 'etsuran', op: '足す' },
  { who: 'etsuran', op: '直す' },
  { who: 'etsuran', op: '消す' },
] as const)('MAP-071 $who がマーカーの位置を$opとしたら、「この操作を行う権限がありません」と断り、何も変わらない', async ({ who, op }) => {
  const p = await background();
  const as = p[who];
  const res =
    op === '足す'
      ? await as.post(`/maps/${WAREHOUSE}/markers`, { revision: BACKGROUND_REVISION, marker: MARKER_1 })
      : op === '直す'
        ? await as.put(`/maps/${WAREHOUSE}/markers/0`, { revision: BACKGROUND_REVISION, marker: { ...MARKER_0, yawDeg: 0 } })
        : await as.delete(`/maps/${WAREHOUSE}/markers/0?revision=${BACKGROUND_REVISION}`);
  expect(res).toEqual({ status: 403, body: { error: FORBIDDEN } });
  expect(await rows(WAREHOUSE)).toEqual([toRow(WAREHOUSE, MARKER_0)]);
  await expectNoMarkersSent(p.ope_a, WAREHOUSE);
});

test.each(['ope_a', 'etsuran'] as const)('MAP-072 %s も、地図のマーカーの番号・貼り方・位置・下辺の高さ・向きを見られる', async (who) => {
  const p = await background();
  expect(await p[who].get(`/maps/${WAREHOUSE}/markers`)).toEqual({ status: 200, body: { mapId: WAREHOUSE, revision: BACKGROUND_REVISION, markers: [MARKER_0] } });
});

test('MAP-074 二人の管理者がほぼ同時に同じ地図のマーカーの位置を直したら、別のマーカーを直していても、後から来たほうを断る', async () => {
  const p = await background();
  // 二人とも、版 1 のマーカーの位置を見てから直す。kanri_a の頼みが先に届く
  const first = await p.kanri_a.put(`/maps/${WAREHOUSE}/markers/0`, { revision: BACKGROUND_REVISION, marker: { ...MARKER_0, yawDeg: 120 } });
  const second = await p.kanri_b.post(`/maps/${WAREHOUSE}/markers`, { revision: BACKGROUND_REVISION, marker: MARKER_1 });
  expect(first.status).toBe(200);
  expect(second).toEqual({ status: 409, body: { error: 'ほかの管理者がこの地図のマーカーの位置を直しました。表示を新しくしてから、もう一度直してください' } });
  expect(await rows(WAREHOUSE)).toEqual([toRow(WAREHOUSE, { ...MARKER_0, yawDeg: 120 })]);
});

test('MAP-073 マーカーの位置を直したら、その地図の一覧を全車両に送り、あとからつながった車両にも届ける', async () => {
  const p = await background();
  expect((await p.kanri_a.post(`/maps/${WAREHOUSE}/markers`, { revision: BACKGROUND_REVISION, marker: MARKER_1 })).status).toBe(201);
  await world.vehicles.waitForMarkers((l) => l.mapId === WAREHOUSE && l.revision === 2);
  const late = await FakeVehicles.connect();
  try {
    const got = await late.waitForMarkers((l) => l.mapId === WAREHOUSE);
    expect(got).toMatchObject({ revision: 2, retained: true });
    expect(got.markers.map((m) => m.id)).toEqual([0, 1]);
  } finally {
    await late.close();
  }
});

test('MAP-077 この機能を入れたとき、今のマーカーの位置（マーカー 0〜3）は demo_map のものとして残り、下辺の高さだけ 0.05 m に上がり、ほかの地図は空である', async () => {
  const admin = await world.api.loginAs('ADMIN', 'kanri_a');
  // DB を作るとき（migration）に入る中身を、空にした DB にもう一度入れる
  const migration = (name: string) => readFileSync(path.join(__dirname, `../../../prisma/migrations/${name}/migration.sql`), 'utf-8');
  for (const sql of migration('20261209000000_marker_positions').split(';').filter((s) => /INSERT INTO/.test(s))) await testDb().$executeRawUnsafe(sql);
  // 見本の下辺の高さを 0.05 m に上げる（2026-12-10）
  await testDb().$executeRawUnsafe(migration('20261210000000_demo_markers_bottom_height'));
  // 入れる前の中身：自律走行PC のマーカーの位置のファイル
  const file = parse(readFileSync(path.join(__dirname, '../../../../edge_ai/ros2_ws/src/agv_vision/config/markers/demo_map.yaml'), 'utf-8')) as {
    markers: { id: number; mount: string; x: number; y: number; z: number; facing_deg: number }[];
  };
  const res = await admin.get<{ markers: unknown[] }>('/maps/demo_map/markers');
  expect(res.body.markers).toEqual(file.markers.map((m) => ({ id: m.id, mount: m.mount, x: m.x, y: m.y, heightM: m.z, yawDeg: m.facing_deg })));
  expect(res.body.markers.map((m) => markerBottomHeightM((m as { heightM: number }).heightM))).toEqual([0.05, 0.05, 0.05, 0.05]);
  for (const other of [WAREHOUSE, 'classroom', 'classroom_2']) {
    expect((await admin.get(`/maps/${other}/markers`)).body).toEqual({ mapId: other, revision: 0, markers: [] });
  }
});
