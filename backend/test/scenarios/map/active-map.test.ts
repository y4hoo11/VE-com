// spec/map/active-map.feature のシナリオのテスト（地点のファイルが無い地図）。外の窓口（HTTP の API・DB）だけを通す（docs/architecture.md の 16.1）。
// 地点のファイルは、test/support/setupEnv.ts がこのテストのファイルのために写した一時フォルダー（WAYPOINTS_DIR）にある。
// admin_b1 には、本物でも地図のための地点のファイルが無い。「共通の地点のファイル」は、今は本物には無いので、その一時フォルダーに置いて作る。
//
// 使用する地図を全車両に配るシナリオ（MAP-001・002・030・031・032・085・086）は、MQTT のメッセージ（agv/config/map）と開発者向けの記録で確かめる。
// 管理者への知らせ（MAP-032）は、ログインしている管理者の画面に届く知らせ（Socket.IO の notice:new）で確かめる。
//
// 書いていないもの：
//   - MAP-041（地点を示さず、見る人の役割で文を変えて示す）… 画面だけが決めること。frontend の WaypointPanel.test.tsx と store/map.test.ts が確かめる
import fs from 'node:fs';
import path from 'node:path';
import mqtt from 'mqtt';
import { afterEach, beforeAll, expect, inject, test } from 'vitest';
import { TaskStatus } from '@prisma/client';
import { eventually, FakeVehicles, givenSetting, givenTask, givenVehicle, setupScenario, testDb, TEST_PASSWORD, type CapturedMap } from '../../support';

const world = setupScenario();

const commonFile = path.join(process.env.WAYPOINTS_DIR!, 'waypoints.yaml');

afterEach(() => {
  fs.rmSync(commonFile, { force: true });
});

test('MAP-021 使用する地図のための地点のファイルが無ければ、運行管理システムは共通の地点を使わず、割り当てずに待ちの理由を付ける', async () => {
  // Given 使用する地図は admin_b1 で、admin_b1 のための地点のファイルは無い
  await givenSetting('dispatch.auto_enabled', 'ON');
  await givenSetting('map.active', 'admin_b1');
  expect(fs.existsSync(path.join(process.env.WAYPOINTS_DIR!, 'waypoints', 'admin_b1.yaml'))).toBe(false);
  // And 共通の地点のファイルに、名前 Dock-A（x 1.0・y 2.0）がある
  fs.writeFileSync(commonFile, 'waypoints:\n  - name: Dock-A\n    x: 1.0\n    y: 2.0\n');
  // And AGV-01 は空いている車両である
  await givenVehicle({ id: 'AGV-01' });
  // And 割り当て待ちのタスクXの出発地が Dock-A、目的地が Dock-B で、自動割り当ての対象である
  await givenTask({ id: 'X021', title: 'タスクX', startLocation: 'Dock-A', targetLocation: 'Dock-B' });

  // When 自動割り当てが走る
  const operator = await world.api.loginAs('OPERATOR');
  await operator.post('/dispatch/auto/run');

  // Then タスクXは割り当て待ちのままである
  // And タスクXの待ちの理由は「出発地「Dock-A」が地図 admin_b1 にありません」
  await eventually(async () => {
    const tasks = await operator.get<{ id: string; autoDispatchNote: string | null }[]>('/tasks');
    expect(tasks.body.find((t) => t.id === 'X021')?.autoDispatchNote).toBe('出発地「Dock-A」が地図 admin_b1 にありません');
  });
  expect((await testDb().task.findUniqueOrThrow({ where: { id: 'X021' } })).status).toBe(TaskStatus.PENDING);
});

// =====================================================================
// Rule: 運行管理システムは、設定「使用する地図の切り替え」の地図を全車両に配る
// =====================================================================

/** 起動したとき（setupScenario の beforeAll で backend が立ったとき）に、車両が受け取った地図。beforeEach で忘れる前に写しておく */
let mapsAtStartup: CapturedMap[] = [];
beforeAll(() => {
  mapsAtStartup = [...world.vehicles.maps];
});

/** 運行管理システムが今送った地図（ブローカーが覚えていた分を除く） */
const sentMaps = () => world.vehicles.maps.filter((m) => !m.retained).map((m) => m.mapId);

/**
 * 通信網が切れて、運行管理システムがつながり直す。
 * 運行管理システムと同じ名前（MQTT のクライアント ID）でブローカーにつなぐと、ブローカーは運行管理システムの接続を切る。
 * 運行管理システムは 2 秒後に自分でつなぎ直す（shared/config/mqtt.ts の reconnectPeriod）。
 * クライアント ID だけは外から分からないので、運行管理システムの MQTT の接続から読む
 */
async function cutBackendConnection() {
  const { mqttClient } = await import('../../../src/shared/config/mqtt');
  const intruder = await mqtt.connectAsync(inject('testMqttUrl'), { clientId: mqttClient.options.clientId, clean: true, reconnectPeriod: 0 });
  await intruder.endAsync();
}

/** 運行管理システムが地図を送り直すまで待つ（つなぎ直しに 2 秒かかる） */
const RECONNECT_TIMEOUT_MS = 10000;

test('MAP-001 運行管理システムは、車両との通信網につながったら、使用する地図を全車両に送る（起動したとき）', () => {
  // Given 使用する地図は demo_map である（backend を立てる前に DB を空にしたので、一度も保存されていない。MAP-031）
  // When 起動したとき、運行管理システムが車両との通信網につながる
  // Then 運行管理システムは、全車両に「使用する地図は demo_map」と送る
  //   テストの道具（support/backend.ts）は、2 秒たっても地図が届かなければ、同じ送り方でもう一度送らせる。
  //   そのため、このテストだけでは「つながったときに送った」と見分けられない。起動の前後のつながり方の違いは、activeMapPublishing.test.ts が確かめる
  expect(mapsAtStartup).toContainEqual({ mapId: 'demo_map', retained: false });
});

test('MAP-001 運行管理システムは、車両との通信網につながったら、使用する地図を全車両に送る（通信網が切れて、つながり直したとき）', async () => {
  // Given 使用する地図は demo_map である
  await givenSetting('map.active', 'demo_map');
  expect(sentMaps()).toEqual([]);
  // When 通信網が切れて、つながり直したとき、運行管理システムが車両との通信網につながる
  await cutBackendConnection();
  // Then 運行管理システムは、全車両に「使用する地図は demo_map」と送る
  await eventually(() => expect(sentMaps()).toEqual(['demo_map']), RECONNECT_TIMEOUT_MS);
});

test('MAP-085 地図を送ったあとでつながった車両にも、使用する地図が届く', async () => {
  // Given 使用する地図は demo_map である
  await givenSetting('map.active', 'demo_map');
  // And 運行管理システムは、全車両に「使用する地図は demo_map」と送り終えている
  await cutBackendConnection();
  await eventually(() => expect(sentMaps()).toEqual(['demo_map']), RECONNECT_TIMEOUT_MS);
  // And AGV-01 は、そのとき車両との通信網につながっていなかった（Background の「AGV-01 が登録されている」も入れる）
  await givenVehicle({ id: 'AGV-01' });
  // When AGV-01 が車両との通信網につながる
  //   使用する地図は全車両で共通のトピック（agv/config/map）で届くので、AGV-01 の代わりに、まだつないでいない車両の代わりをつなぐ
  const agv01 = await FakeVehicles.connect();
  try {
    // Then AGV-01 に「使用する地図は demo_map」が届く（ブローカーが覚えていた分）
    expect(await agv01.waitForMap(() => true)).toEqual({ mapId: 'demo_map', retained: true });
  } finally {
    await agv01.close();
  }
});

test.each(['申請が承認されて', '管理者が直接変えて'] as const)(
  'MAP-030 使用する地図が変わったら、運行管理システムは新しい地図を全車両に送る（%s）',
  async (how) => {
    // Given 使用する地図は demo_map である
    await givenSetting('map.active', 'demo_map');
    // And 運行管理システムは、車両との通信網につながっている（backend を立てたときから）
    const admin = await world.api.loginAs('ADMIN');

    // When <どうやって>、使用する地図が warehouse_a に変わる
    if (how === '申請が承認されて') {
      // オペレーターが申請し、管理者が承認して反映する（使用する地図は、反映したときに変わる）
      const operator = await world.api.loginAs('OPERATOR');
      const submitted = await operator.post<{ id: string }>('/change-requests', { key: 'map', value: 'warehouse_a', reason: '倉庫Aで走らせる', effect: '倉庫Aの地点を使える' });
      expect(submitted.status).toBe(201);
      expect((await admin.post(`/change-requests/${submitted.body.id}/review`, { decision: 'APPROVE', comment: '' })).status).toBe(200);
      // 承認しただけでは、まだ送らない（印の命令が届いたら、それより前に送った地図も届いている。support/flush.ts）
      await world.flushCommands(operator);
      expect(sentMaps()).toEqual([]);
      expect((await admin.post(`/change-requests/${submitted.body.id}/apply`, { signature: TEST_PASSWORD })).status).toBe(200);
    } else {
      expect((await admin.post('/settings/direct', { key: 'map', value: 'warehouse_a', signature: TEST_PASSWORD })).status).toBe(201);
    }

    // Then 運行管理システムは、全車両に「使用する地図は warehouse_a」と送る
    await eventually(() => expect(sentMaps()).toEqual(['warehouse_a']));
  },
);

test.each(['一度も保存されていない', '空の値が保存されている'] as const)(
  'MAP-031 使用する地図が決められていなければ、運行管理システムは demo_map を全車両に送る（%s）',
  async (stored) => {
    // Given 設定「使用する地図の切り替え」は、<保存の状態>
    if (stored === '空の値が保存されている') await givenSetting('map.active', '');
    expect(await testDb().systemSetting.findUnique({ where: { key: 'map.active' } })).toEqual(stored === '空の値が保存されている' ? expect.objectContaining({ value: '' }) : null);
    // When 運行管理システムが車両との通信網につながる
    await cutBackendConnection();
    // Then 運行管理システムは、全車両に「使用する地図は demo_map」と送る
    await eventually(() => expect(sentMaps()).toEqual(['demo_map']), RECONNECT_TIMEOUT_MS);
  },
);

test.each([
  { label: 'bad/name', name: 'bad/name' },
  { label: '倉庫A', name: '倉庫A' },
  { label: 'a を 65 文字並べた名前', name: 'a'.repeat(65) },
])('MAP-002 地図の名前が決まりに合わなければ、運行管理システムは車両に送らず、開発者向けの記録に残す（$label）', async ({ name }) => {
  // Given 設定「使用する地図の切り替え」に <名前> が保存されている
  await givenSetting('map.active', name);
  // When 運行管理システムが車両との通信網につながる
  await cutBackendConnection();
  // And 開発者向けの記録に MAP_ID_INVALID（error。地図の名前「<名前>」付き）が残る
  await eventually(
    () => expect(world.devLog.records()).toContainEqual(expect.objectContaining({ level: 'error', event: 'MAP_ID_INVALID', detail: { mapId: name } })),
    RECONNECT_TIMEOUT_MS,
  );
  // Then 運行管理システムは、車両に地図を送らない
  //   地図も命令と同じ接続から QoS 1 で送るので、印の命令が届いたら、それより前に送った地図も届いている（support/flush.ts）
  await world.flushCommands(await world.api.loginAs('OPERATOR'));
  expect(sentMaps()).toEqual([]);
});

test('MAP-086 地図の名前がちょうど 64 文字なら、運行管理システムは全車両に送る', async () => {
  // Given 設定「使用する地図の切り替え」に、a を 64 文字並べた名前が保存されている
  const name = 'a'.repeat(64);
  await givenSetting('map.active', name);
  // When 運行管理システムが車両との通信網につながる
  await cutBackendConnection();
  // Then 運行管理システムは、全車両に「使用する地図は（a を 64 文字並べた名前）」と送る
  await eventually(() => expect(sentMaps()).toEqual([name]), RECONNECT_TIMEOUT_MS);
  expect(world.devLog.records()).not.toContainEqual(expect.objectContaining({ event: 'MAP_ID_INVALID' }));
});

test('MAP-032 設定を読めなければ、運行管理システムは車両に地図を送らず、管理者全員に知らせる', async () => {
  // 管理者全員（2人）と、管理者でないオペレーターが、運行管理システムを開いている（ログインは設定を読むので、先に済ませる）
  const operator = await world.api.loginAs('OPERATOR');
  const admins = [await world.openScreen(await world.api.loginAs('ADMIN', 'kanri_a')), await world.openScreen(await world.api.loginAs('ADMIN', 'kanri_b'))];
  const operatorScreen = await world.openScreen(operator);
  // Given 設定を読もうとすると、失敗が返る（設定の表の名前を一時的に変えて、読めなくする）
  await testDb().$executeRawUnsafe('ALTER TABLE system_settings RENAME TO system_settings_hidden');
  try {
    // When 運行管理システムが車両との通信網につながる
    await cutBackendConnection();
    // Then 管理者全員に「設定を読み込めなかったため、使用地図を車両に送れませんでした。」と知らせる
    for (const admin of admins) {
      expect(await admin.waitForEvent<{ level: string; text: string; vehicleId: string | null; always: boolean }>('notice:new', () => true, RECONNECT_TIMEOUT_MS)).toMatchObject({
        level: 'ERROR',
        text: '設定を読み込めなかったため、使用地図を車両に送れませんでした。',
        vehicleId: null,
        always: false,
      });
    }
    // And 開発者向けの記録に MAP_READ_FAILED（error。読めなかった理由付き）が残る
    expect(world.devLog.records()).toContainEqual(expect.objectContaining({ level: 'error', event: 'MAP_READ_FAILED', err: expect.objectContaining({ message: expect.any(String) }) }));
  } finally {
    await testDb().$executeRawUnsafe('ALTER TABLE system_settings_hidden RENAME TO system_settings');
  }
  // 管理者でない人には知らせない
  expect(operatorScreen.eventsNamed('notice:new')).toEqual([]);
  // And 運行管理システムは、車両に地図を送らない（印の命令が届いたら、それより前に送った地図も届いている。support/flush.ts）
  await world.flushCommands(operator);
  expect(sentMaps()).toEqual([]);
});
