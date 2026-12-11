// spec/map/waypoint-editing.feature のシナリオ（docs/architecture.md の 16.1）。地図は本物の warehouse_a・demo_map のファイルを読む。
// demo_map は本物と同じく、地図のための地点のファイルが無いものとする（test/support/setupEnv.ts が置いた demo_map のためのファイルを、このテストのファイルの一時フォルダーから外す）。
// Background の地点（Home・Dock-A）は、DB に持っている地点として入れる（版は 1）。
// 画面だけが決めること（MAP-045・059 の消す前の確かめ、直した人を除いて知らせを出すこと）は、frontend のテストが確かめる。
// MAP-050 の「地図で分からない場所」は、warehouse_a に分からない場所が無いので、domain の単体テスト（packages/domain/src/map/waypointRules.test.ts）で確かめる。
// MAP-053〜055（車両が受け取って入れ替える）は @実機。車両の側の決まりは edge_ai の agv_navigation/test が確かめる
import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';
import { TaskStatus } from '@ve-con/domain';
import { givenSetting, givenTask, setupScenario, testDb, type ApiClient } from '../../support';

const world = setupScenario();

fs.rmSync(path.join(process.env.WAYPOINTS_DIR!, 'waypoints', 'demo_map.yaml'), { force: true });

const WAREHOUSE = 'warehouse_a';
const DEMO = 'demo_map';
const FORBIDDEN = 'この操作を行う権限がありません';
const BACKGROUND_REVISION = 1;

type Wp = { name: string; x: number; y: number; thetaDeg: number; aliases: string[]; charger: boolean };
const HOME: Wp = { name: 'Home', x: -10.12, y: -4.28, thetaDeg: 0, aliases: ['充電ステーション'], charger: true };
const DOCK_A: Wp = { name: 'Dock-A', x: -11.93, y: 20.47, thetaDeg: 90, aliases: ['入荷口A'], charger: false };
const DOCK_C: Wp = { name: 'Dock-C', x: 3.0, y: 1.5, thetaDeg: 90, aliases: ['出荷口C'], charger: false };

async function background() {
  await givenSetting('map.active', WAREHOUSE);
  await testDb().waypointMap.create({ data: { mapId: WAREHOUSE, revision: BACKGROUND_REVISION } });
  for (const [seq, w] of [HOME, DOCK_A].entries()) await testDb().waypoint.create({ data: { mapId: WAREHOUSE, seq, ...w } });
  const { map } = await import('../../../src/main/map');
  await map.loadWaypoints();
  return {
    kanri_a: await world.api.loginAs('ADMIN', 'kanri_a'),
    kanri_b: await world.api.loginAs('ADMIN', 'kanri_b'),
    ope_a: await world.api.loginAs('OPERATOR', 'ope_a'),
    etsuran: await world.api.loginAs('VIEWER', 'etsuran'),
  };
}

const rows = async (mapId: string) =>
  (await testDb().waypoint.findMany({ where: { mapId }, orderBy: { seq: 'asc' } })).map(({ name, x, y, thetaDeg, aliases, charger }) => ({ name, x, y, thetaDeg, aliases, charger }));
const changes = () => testDb().waypointChange.findMany({ orderBy: { createdAt: 'asc' } });
const url = (mapId: string, name?: string) => `/maps/${mapId}/waypoints${name ? `/${encodeURIComponent(name)}` : ''}`;
const add = (who: ApiClient, w: Partial<Wp>, mapId = WAREHOUSE, revision = BACKGROUND_REVISION) => who.post(url(mapId), { revision, waypoint: w });
const update = (who: ApiClient, name: string, w: Partial<Wp>, revision = BACKGROUND_REVISION) => who.put(url(WAREHOUSE, name), { revision, waypoint: w });
const remove = (who: ApiClient, name: string, revision = BACKGROUND_REVISION) => who.delete(`${url(WAREHOUSE, name)}?revision=${revision}`);
const toVehicle = (w: Wp) => ({ name: w.name, x: w.x, y: w.y, theta_deg: w.thetaDeg, aliases: w.aliases, charger: w.charger });

/** 何も変わっていない（地点・記録）ことと、地点の一覧が送られていないことを確かめる */
async function expectNothingChanged(operator: ApiClient) {
  expect(await rows(WAREHOUSE)).toEqual([HOME, DOCK_A]);
  expect(await changes()).toEqual([]);
  await world.flushCommands(operator);
  expect(world.vehicles.waypointLists.filter((l) => !l.retained)).toEqual([]);
}

test('MAP-043 管理者が地図の上で選んだ位置に地点を足したら、運行管理システムの地点に加え、記録に残し、全員の画面に知らせ、全車両に送る', async () => {
  const p = await background();
  const opeScreen = await world.openScreen(p.ope_a);
  const res = await add(p.kanri_a, DOCK_C);
  expect(res.status).toBe(201);
  expect(res.body).toEqual({ mapId: WAREHOUSE, revision: 2, waypoints: [HOME, DOCK_A, DOCK_C] });
  expect(await rows(WAREHOUSE)).toEqual([HOME, DOCK_A, DOCK_C]);
  expect(await changes()).toMatchObject([{ mapId: WAREHOUSE, waypointName: 'Dock-C', action: 'ADD', before: null, after: DOCK_C, changedByUserId: p.kanri_a.user!.id, changedByName: 'kanri_a' }]);
  expect(await opeScreen.waitForEvent('waypoints:changed')).toEqual({ mapId: WAREHOUSE, action: 'ADD', name: 'Dock-C', newName: 'Dock-C', revision: 2, byUserId: p.kanri_a.user!.id, byName: 'kanri_a' });
  const sent = await world.vehicles.waitForWaypoints((l) => l.mapId === WAREHOUSE && l.revision === 2);
  expect(sent.waypoints).toEqual([HOME, DOCK_A, DOCK_C].map(toVehicle));
  // 次に地点を引くときから、運行管理システムは Dock-C を使う（だれでも見られる一覧にも出る）
  expect((await p.etsuran.get<{ waypoints: Wp[] }>(url(WAREHOUSE))).body.waypoints.map((w) => w.name)).toEqual(['Home', 'Dock-A', 'Dock-C']);
});

test('MAP-056 管理者が向きを決めずに地点を足したら、向きを 0 度として書く', async () => {
  const p = await background();
  const res = await add(p.kanri_a, { name: 'Dock-C', x: 3.0, y: 1.5 });
  expect(res.status).toBe(201);
  expect((await rows(WAREHOUSE))[2]).toEqual({ name: 'Dock-C', x: 3.0, y: 1.5, thetaDeg: 0, aliases: [], charger: false });
});

test.each([
  { what: '位置を、地図の上で選んだ x -11.00・y 20.00 に、向きを 0 度に動かす', after: { ...DOCK_A, x: -11.0, y: 20.0, thetaDeg: 0 } },
  { what: '名前を Dock-A1 に、別名を「入荷口A」「A口」に変える', after: { ...DOCK_A, name: 'Dock-A1', aliases: ['入荷口A', 'A口'] } },
  { what: '充電の印を付ける', after: { ...DOCK_A, charger: true } },
])('MAP-044 管理者が、どのタスクも使っていない地点を直したら、書き換え、前と後を記録に残し、全車両に送る（$what）', async ({ after }) => {
  const p = await background();
  const opeScreen = await world.openScreen(p.ope_a);
  const res = await update(p.kanri_a, 'Dock-A', after);
  expect(res.status).toBe(200);
  expect(await rows(WAREHOUSE)).toEqual([HOME, after]);
  expect(await changes()).toMatchObject([{ waypointName: 'Dock-A', action: 'UPDATE', before: DOCK_A, after, changedByName: 'kanri_a' }]);
  expect(await opeScreen.waitForEvent('waypoints:changed')).toMatchObject({ mapId: WAREHOUSE, action: 'UPDATE', name: 'Dock-A', newName: after.name, byName: 'kanri_a' });
  const sent = await world.vehicles.waitForWaypoints((l) => l.mapId === WAREHOUSE && l.revision === 2);
  expect(sent.waypoints).toEqual([HOME, after].map(toVehicle));
});

test('MAP-058 管理者が確かめに消すと答えたら、地点を消し、記録に残し、全員の画面に知らせ、全車両に送る', async () => {
  const p = await background();
  const opeScreen = await world.openScreen(p.ope_a);
  const res = await remove(p.kanri_a, 'Dock-A');
  expect(res.status).toBe(200);
  expect(await rows(WAREHOUSE)).toEqual([HOME]);
  expect(await changes()).toMatchObject([{ waypointName: 'Dock-A', action: 'DELETE', before: DOCK_A, after: null, changedByName: 'kanri_a' }]);
  expect(await opeScreen.waitForEvent('waypoints:changed')).toMatchObject({ action: 'DELETE', name: 'Dock-A', newName: null });
  const sent = await world.vehicles.waitForWaypoints((l) => l.mapId === WAREHOUSE && l.revision === 2);
  expect(sent.waypoints).toEqual([toVehicle(HOME)]);
});

test('MAP-046 管理者は、使用していない地図の地点も足せて、全車両にその地図の地点の一覧を送るが、使用する地図の地点は変わらない', async () => {
  const p = await background();
  const dockA = { name: 'Dock-A', x: 0.5, y: 2.0, thetaDeg: 0, aliases: [], charger: false };
  // demo_map は、まだ一度も直していない（地点のファイルの中身を使っている）ので版は 0
  const before = await p.kanri_a.get<{ revision: number }>(url(DEMO));
  const res = await add(p.kanri_a, dockA, DEMO, before.body.revision);
  expect(res.status).toBe(201);
  expect((await rows(DEMO)).at(-1)).toEqual(dockA);
  expect(await rows(WAREHOUSE)).toEqual([HOME, DOCK_A]);
  const sent = await world.vehicles.waitForWaypoints((l) => l.mapId === DEMO);
  expect(sent.waypoints.at(-1)).toEqual(toVehicle(dockA));
});

test.each([
  { start: 'Dock-A', target: 'Home', status: TaskStatus.PENDING, what: '消そうとして、確かめに消すと答える', act: (p: ApiClient) => remove(p, 'Dock-A') },
  { start: 'Dock-A', target: 'Home', status: TaskStatus.ASSIGNED, what: '位置を x -11.00・y 20.00 に動かす', act: (p: ApiClient) => update(p, 'Dock-A', { ...DOCK_A, x: -11.0, y: 20.0 }) },
  { start: 'Dock-A', target: 'Home', status: TaskStatus.IN_PROGRESS, what: '名前を Dock-A1 に変える', act: (p: ApiClient) => update(p, 'Dock-A', { ...DOCK_A, name: 'Dock-A1' }) },
  { start: '入荷口A', target: 'Home', status: TaskStatus.PENDING, what: '別名「入荷口A」を外す', act: (p: ApiClient) => update(p, 'Dock-A', { ...DOCK_A, aliases: [] }) },
  { start: 'Home', target: 'Dock-A', status: TaskStatus.ASSIGNED, what: '位置を x -11.00・y 20.00 に動かす', act: (p: ApiClient) => update(p, 'Dock-A', { ...DOCK_A, x: -11.0, y: 20.0 }) },
  { start: 'Home', target: '入荷口A', status: TaskStatus.IN_PROGRESS, what: '別名「入荷口A」を「入荷口A1」に変える', act: (p: ApiClient) => update(p, 'Dock-A', { ...DOCK_A, aliases: ['入荷口A1'] }) },
])('MAP-047 未完了のタスクの出発地・目的地になっている地点は、断り、使っているタスクを示し、何も変わらない（$status の $start → $target、$what）', async ({ start, target, status, act }) => {
  const p = await background();
  await givenTask({ id: 'task-x', title: 'タスクX', startLocation: start, targetLocation: target, status });
  const res = await act(p.kanri_a);
  expect(res.status).toBe(409);
  expect(res.body).toEqual({
    error: 'この地点はタスク（タスクX）が使っているので、変えられません。タスクが終わるか、タスクを取り消すか中止してから変えてください',
    tasks: [{ id: 'task-x', title: 'タスクX' }],
  });
  await expectNothingChanged(p.kanri_a);
});

test('MAP-047 完了・失敗・取り消し済みのタスクが使っていても、断らない', async () => {
  const p = await background();
  await givenTask({ id: 'task-done', title: '終わったタスク', startLocation: 'Dock-A', targetLocation: 'Home', status: TaskStatus.COMPLETED });
  expect((await remove(p.kanri_a, 'Dock-A')).status).toBe(200);
});

test('MAP-060 未完了のタスクが使っている地点にも、別名を足すことは受け付ける', async () => {
  const p = await background();
  await givenTask({ id: 'task-x', title: 'タスクX', startLocation: 'Dock-A', targetLocation: 'Home', status: TaskStatus.IN_PROGRESS });
  const after = { ...DOCK_A, aliases: ['入荷口A', 'A口'] };
  const res = await update(p.kanri_a, 'Dock-A', after);
  expect(res.status).toBe(200);
  expect((await rows(WAREHOUSE))[1].aliases).toEqual(['入荷口A', 'A口']);
  expect(await changes()).toMatchObject([{ waypointName: 'Dock-A', action: 'UPDATE', before: DOCK_A, after, changedByName: 'kanri_a' }]);
  await world.vehicles.waitForWaypoints((l) => l.mapId === WAREHOUSE && l.revision === 2);
  expect((await testDb().task.findUniqueOrThrow({ where: { id: 'task-x' } })).startLocation).toBe('Dock-A');
});

test.each([
  { what: '名前が空', w: { name: '' }, status: 400, error: '地点の名前を入力してください' },
  { what: '名前が空白だけ', w: { name: '   ' }, status: 400, error: '地点の名前を入力してください' },
  { what: '名前が「D」を 65 個並べたもの', w: { name: 'D'.repeat(65) }, status: 400, error: '地点の名前・別名は64文字までにしてください' },
  { what: '別名が「別」を 65 個並べたもの', w: { name: 'Dock-C', aliases: ['別'.repeat(65)] }, status: 400, error: '地点の名前・別名は64文字までにしてください' },
  { what: '名前 dock-a（Dock-A の名前と重なる）', w: { name: 'dock-a' }, status: 409, error: '「dock-a」は、地点 Dock-A の名前・別名と重なっています' },
  { what: '別名「入荷口A」（Dock-A の別名と重なる）', w: { name: 'Dock-C', aliases: ['入荷口A'] }, status: 409, error: '「入荷口A」は、地点 Dock-A の名前・別名と重なっています' },
  { what: '別名「dock-c」（自分の名前と重なる）', w: { name: 'Dock-C', aliases: ['dock-c'] }, status: 400, error: '「dock-c」は、この地点の名前・別名と重なっています' },
  { what: '別名「C口」「c口」（自分の別名どうしで重なる）', w: { name: 'Dock-C', aliases: ['C口', 'c口'] }, status: 400, error: '「c口」は、この地点の名前・別名と重なっています' },
])('MAP-048 足す地点の名前・別名が正しくなければ、運行管理システムは断り、何も変わらない（$what）', async ({ w, status, error }) => {
  const p = await background();
  const res = await add(p.kanri_a, { x: 3.0, y: 1.5, ...w });
  expect(res.status).toBe(status);
  expect(res.body).toEqual({ error });
  await expectNothingChanged(p.kanri_a);
});

test.each([
  { what: '名前を home に変える', w: { ...DOCK_A, name: 'home' }, status: 409, error: '「home」は、地点 Home の名前・別名と重なっています' },
  { what: '別名「充電ステーション」を足す', w: { ...DOCK_A, aliases: ['入荷口A', '充電ステーション'] }, status: 409, error: '「充電ステーション」は、地点 Home の名前・別名と重なっています' },
  { what: '別名「DOCK-A」を足す', w: { ...DOCK_A, aliases: ['入荷口A', 'DOCK-A'] }, status: 400, error: '「DOCK-A」は、この地点の名前・別名と重なっています' },
  { what: '名前を 入荷口a に変える', w: { ...DOCK_A, name: '入荷口a' }, status: 400, error: '「入荷口a」は、この地点の名前・別名と重なっています' },
])('MAP-061 地点の名前・別名を変えるときも、重なるなら断り、何も変わらない（$what）', async ({ w, status, error }) => {
  const p = await background();
  const res = await update(p.kanri_a, 'Dock-A', w);
  expect(res.status).toBe(status);
  expect(res.body).toEqual({ error });
  await expectNothingChanged(p.kanri_a);
});

test('MAP-049 地点の名前・別名が、前後の空白を除いてちょうど 64 文字なら、受け付け、前後の空白を取って書く', async () => {
  const p = await background();
  const res = await add(p.kanri_a, { name: ` ${'D'.repeat(64)} `, aliases: ['別'.repeat(64)], x: 3.0, y: 1.5 });
  expect(res.status).toBe(201);
  expect((await rows(WAREHOUSE))[2]).toMatchObject({ name: 'D'.repeat(64), aliases: ['別'.repeat(64)] });
});

test.each([
  { what: '地図の外', pos: { x: 40.0, y: 1.5 }, error: 'その位置は地図の外です。地図の中を選んでください' },
  { what: '壁から 0.10 m の場所', pos: { x: -13.5, y: 0.95 }, error: 'その位置は壁や障害物に近すぎます。車両が通れる場所を選んでください' },
])('MAP-050 地点の位置が車両の通れない場所なら、運行管理システムは断り、何も変わらない（$what）', async ({ pos, error }) => {
  const p = await background();
  const res = await add(p.kanri_a, { name: 'Dock-C', ...pos });
  expect(res.status).toBe(400);
  expect(res.body).toEqual({ error });
  await expectNothingChanged(p.kanri_a);
});

test.each([
  { who: 'ope_a', what: '地点を足す', act: (u: ApiClient) => add(u, { name: 'Dock-C', x: 3.0, y: 1.5 }) },
  { who: 'etsuran', what: 'Dock-A を動かす', act: (u: ApiClient) => update(u, 'Dock-A', { ...DOCK_A, x: -11.0, y: 20.0 }) },
  { who: 'etsuran', what: 'Dock-A の名前を変える', act: (u: ApiClient) => update(u, 'Dock-A', { ...DOCK_A, name: 'Dock-A1' }) },
  { who: 'ope_a', what: 'Dock-A を消す', act: (u: ApiClient) => remove(u, 'Dock-A') },
] as const)('MAP-051 オペレーター・閲覧者が地点を直そうとしたら、運行管理システムは断り、何も変わらない（$who が $what）', async ({ who, act }) => {
  const p = await background();
  const res = await act(p[who]);
  expect(res.status).toBe(403);
  expect(res.body).toEqual({ error: FORBIDDEN });
  await expectNothingChanged(p.kanri_a);
});

test.each([
  { what: 'Dock-A を x -11.00・y 20.00 に動かす', act: (u: ApiClient) => update(u, 'Dock-A', { ...DOCK_A, x: -11.0, y: 20.0 }), unchanged: { name: 'Dock-A1', x: DOCK_A.x, y: DOCK_A.y } },
  { what: 'Home の充電の印を外す', act: (u: ApiClient) => update(u, 'Home', { ...HOME, charger: false }), unchanged: { name: 'Home', charger: true } },
])('MAP-057 二人の管理者がほぼ同時に同じ地図の地点を直したら、後から来たほうを断り、先の直しだけが残る（kanri_b が $what）', async ({ act, unchanged }) => {
  const p = await background();
  const bScreen = await world.openScreen(p.kanri_b);
  // 二人とも版 1 の地図の画面を開いている。kanri_a が先に直す
  expect((await update(p.kanri_a, 'Dock-A', { ...DOCK_A, name: 'Dock-A1' })).status).toBe(200);
  const res = await act(p.kanri_b);
  expect(res.status).toBe(409);
  expect(res.body).toEqual({ error: 'ほかの管理者が先に地点を直しました。読み直してから直してください' });
  const now = await rows(WAREHOUSE);
  expect(now[1].name).toBe('Dock-A1');
  expect(now.find((w) => w.name === unchanged.name)).toMatchObject(unchanged);
  expect(await changes()).toMatchObject([{ changedByName: 'kanri_a' }]);
  await bScreen.waitForEvent('waypoints:changed', (e: { byName: string }) => e.byName === 'kanri_a');
  await world.flushCommands(p.kanri_a);
  expect(world.vehicles.waypointLists.filter((l) => !l.retained).map((l) => l.revision)).toEqual([2]);
  expect(world.vehicles.waypointLists.at(-1)!.waypoints.map((w) => w.name)).toEqual(['Home', 'Dock-A1']);
});

test('MAP-052 地点を直したら、その地図の地点の一覧を全車両に retain で送る（あとからつながった車両にも届く）', async () => {
  const p = await background();
  await add(p.kanri_a, DOCK_C);
  const sent = await world.vehicles.waitForWaypoints((l) => l.mapId === WAREHOUSE && l.revision === 2);
  expect(sent.waypoints.map((w) => w.name)).toEqual(['Home', 'Dock-A', 'Dock-C']);
  // あとからつながった車両の代わりに、つなぎ直して retain で届くことを確かめる
  const late = await (await import('../../support')).FakeVehicles.connect();
  try {
    const kept = await late.waitForWaypoints((l) => l.mapId === WAREHOUSE && l.retained);
    expect(kept.revision).toBe(2);
  } finally {
    await late.close();
  }
});
