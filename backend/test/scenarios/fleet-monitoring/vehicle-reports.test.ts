// spec/fleet-monitoring/vehicle-reports.feature のシナリオのテスト。外の窓口（MQTT・HTTP の API・画面の Socket.IO・DB）だけを通す（docs/architecture.md の 16.1）
//
// 書いていないもの：
//   - FLEET-080 の「tanaka に位置・向きがこう示される」、FLEET-082 の「示される」「読み込み直すと — と示される」… 画面が決めることなので、
//     frontend/src/features/fleet-monitoring/Drawer.test.tsx が確かめる。ここでは、画面に届く知らせと、読み込み直したときに画面が読む車両の一覧を確かめる
//   - FLEET-084・111（経路）、FLEET-090〜093・112・113（車両の記録）… このファイルではまだ扱っていない
import { expect, test } from 'vitest';
import { LogLevel, VehicleStatus, type Prisma } from '@prisma/client';
import { eventually, givenVehicle, setupScenario, testDb } from '../../support';

const world = setupScenario();

const ID = 'AGV-01';
const OFFLINE_AFTER_MS = 5000;
const LOG_HEARTBEAT_LOST = `定期報告が${OFFLINE_AFTER_MS / 1000}秒以上届かないため、オフラインにしました`;

const vehicle = () => testDb().vehicle.findUniqueOrThrow({ where: { id: ID } });

/** Background: 車両 AGV-01 が表示名「1号機」で登録されている。Given の「待機中で、電池 90%、位置 (-3, -0.8)、地図 demo_map」も入れる */
const givenAgv01 = (over: Partial<Prisma.VehicleUncheckedCreateInput> = {}) =>
  givenVehicle({ id: ID, name: '1号機', status: VehicleStatus.IDLE, batteryLevel: 90, currentX: -3, currentY: -0.8, currentMapId: 'demo_map', ...over });

// ---- 定期報告の電池・位置・向き・地図は保存する。ほかの値は保存せず、画面に流すだけ ----

test('FLEET-080 定期報告が届いたら、電池・位置・向き・地図を保存し、画面に知らせる', async () => {
  // 最後に届いた時刻が「今になる」ことを見分けるため、少し前にしておく（5秒より前にすると、見回りが通信断にしてしまう）
  await givenAgv01({ lastHeartbeat: new Date(Date.now() - 2000) });
  const tanaka = await world.openScreen(await world.api.loginAs('OPERATOR', 'tanaka'));
  const other = await world.openScreen(await world.api.loginAs('VIEWER', 'yamada'));
  const before = new Date();

  await world.vehicles.telemetry(ID, { status: 'IDLE', battery: 75, x: 2.25, y: 1, theta: 1.57, mapId: 'demo_map' });

  // 開いているすべての画面に知らせる
  const copied = { id: ID, batteryLevel: 75, currentX: 2.25, currentY: 1, currentTheta: 1.57, currentMapId: 'demo_map' };
  for (const screen of [tanaka, other]) {
    expect(await screen.waitForEvent<Record<string, unknown>>('vehicle:update', (p) => p.id === ID)).toMatchObject(copied);
  }
  const v = await vehicle();
  expect({ batteryLevel: v.batteryLevel, x: v.currentX, y: v.currentY, theta: v.currentTheta, mapId: v.currentMapId }).toEqual({
    batteryLevel: 75,
    x: 2.25,
    y: 1,
    theta: 1.57,
    mapId: 'demo_map',
  });
  expect(v.lastHeartbeat!.getTime()).toBeGreaterThanOrEqual(before.getTime());
});

test('FLEET-110 定期報告に入っていない項目は、前の値のまま変えない', async () => {
  await givenAgv01();
  await world.vehicles.telemetry(ID, { status: 'IDLE', battery: 88 });
  await eventually(async () => expect((await vehicle()).batteryLevel).toBe(88));
  const v = await vehicle();
  expect({ x: v.currentX, y: v.currentY, mapId: v.currentMapId }).toEqual({ x: -3, y: -0.8, mapId: 'demo_map' });
});

test.each([
  [150, 100],
  [-5, 0],
])('FLEET-081 電池に範囲の外の %s が届いたら、%s に丸めて保存する', async (sent, saved) => {
  await givenAgv01();
  await world.vehicles.telemetry(ID, { status: 'IDLE', battery: sent });
  await eventually(async () => expect((await vehicle()).batteryLevel).toBe(saved));
});

test('FLEET-082 速さ・自己位置の確かさ・ラズパイの温度は保存せず、届いたときに示すだけ', async () => {
  await givenAgv01();
  const tanakaUser = await world.api.loginAs('OPERATOR', 'tanaka');
  const tanaka = await world.openScreen(tanakaUser);

  await world.vehicles.telemetry(ID, { status: 'IDLE', speed: 0.3, locQuality: 0.9, piTemp: 45.2 });

  // 届いたときは、画面に流す
  const update = await tanaka.waitForEvent<{ id: string; telemetry?: Record<string, unknown> }>('vehicle:update', (p) => p.id === ID);
  expect(update.telemetry).toMatchObject({ speed: 0.3, locQuality: 0.9, piTemp: 45.2 });

  // 保存された内容には無い
  const saved = (await vehicle()) as Record<string, unknown>;
  for (const key of ['speed', 'locQuality', 'piTemp']) expect(saved).not.toHaveProperty(key);

  // 読み込み直したときに画面が読む車両の一覧にも無い（だから画面は「—」と示す）
  const list = await tanakaUser.get<Record<string, unknown>[]>('/vehicles');
  expect(list.status).toBe(200);
  const listed = list.body.find((v) => v.id === ID)!;
  expect(listed).toBeDefined();
  for (const key of ['speed', 'locQuality', 'piTemp', 'telemetry']) expect(listed).not.toHaveProperty(key);
});

test('FLEET-083 自律走行PC が止まったら、車体の安全装置から状態の入っていない定期報告が届き続けていても、5000 ミリ秒で通信断にする', async () => {
  // 自律走行PC が止まり、状態の入った定期報告が 5000 ミリ秒より長く届いていない
  await givenAgv01({ batteryLevel: 80, lastHeartbeat: new Date(Date.now() - OFFLINE_AFTER_MS * 2) });

  // 車体の安全装置からは、状態の入っていない定期報告（電池 70%）が届き続けている
  const sent: Promise<unknown>[] = [];
  const keepSending = setInterval(() => sent.push(world.vehicles.telemetry(ID, { battery: 70 })), 200);
  try {
    // 見回り（1秒ごと）が走ると、通信断になる
    await eventually(async () => {
      const v = await vehicle();
      expect(v.status).toBe(VehicleStatus.OFFLINE);
      // 状態の入っていない定期報告の値は写している
      expect(v.batteryLevel).toBe(70);
    });
  } finally {
    clearInterval(keepSending);
    await Promise.all(sent); // 送りかけのものを、テストが終わる前に送り終える
  }
  await eventually(async () =>
    expect(await testDb().vehicleLog.findMany({ where: { vehicleId: ID }, select: { logLevel: true, message: true } })).toEqual([
      { logLevel: LogLevel.WARN, message: LOG_HEARTBEAT_LOST },
    ]),
  );
});
