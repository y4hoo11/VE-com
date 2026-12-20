// spec/fleet-monitoring/vehicle-status.feature の FLEET-036・037（緊急停止の命令の送り直し）と、
// spec/safety/emergency-stop.feature の SAFETY-057（通信断の車両の緊急停止）のシナリオのテスト。外の窓口だけを通す（docs/architecture.md の 16.1）。
//   - 車両に届く命令（agv/{id}/command）・車両の記録（DB）・画面への知らせ（Socket.IO）で確かめる
//   - 「画面に大きく出る」は、全員の画面に届く赤い帯の一覧（estop:undelivered）。「管理者アカウントのベル」は、ログインしている管理者の画面にだけ届く知らせ（notice:new）
//   - 1000 ミリ秒は本物の時計で待つ（短いので）。999 ミリ秒・1000 ミリ秒の境目は、時計を偽物にした単体テスト（src/safety/application/estopRetry.test.ts）が確かめる
// 車両の状態を作業中にするところと、帯・ベルの見せ方は、ほかのテストにある（vehicle-status.test.ts、frontend の app/estopNotice.test.tsx）。
// 通信網につながっていないとき（SAFETY-014）は、運行管理システムとブローカーの間を切るので、別のファイル（safety/emergency-broker-down.test.ts）
import { expect, test } from 'vitest';
import { LogLevel, VehicleStatus } from '@prisma/client';
import { eventually, givenVehicle, setupScenario, testDb, type Screen } from '../../support';

const world = setupScenario();

/** 緊急停止の命令を送り直す間 [ms]（FLEET-036） */
const RETRY_MS = 1000;
/** 送り直しを待つときの余裕（見回りは 0.1 秒ごと。命令がブローカーを通って届くまでの分も足す） */
const SLACK_MS = 600;

const estopsTo = (id: string) => world.vehicles.commandsFor(id).filter((c) => c.action === 'EMERGENCY_STOP').length;
const logsOf = async (id: string) =>
  (await testDb().vehicleLog.findMany({ where: { vehicleId: id }, orderBy: { id: 'asc' } })).map((l) => ({ level: l.logLevel, message: l.message }));
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
const undeliveredText = (id: string) => `車両 ${id} に緊急停止が届いていません`;

type Band = { vehicles: { vehicleId: string; text: string }[] };
type Notice = { key: string; level: string; text: string; vehicleId: string | null; always: boolean };
const bandShows = (id: string) => (b: Band) => b.vehicles.some((v) => v.vehicleId === id);

/** 管理者・オペレーター・閲覧者が、運行管理システムを開いている */
async function openScreens() {
  const admin = await world.openScreen(await world.api.loginAs('ADMIN'));
  const operator = await world.openScreen(await world.api.loginAs('OPERATOR', 'tanaka'));
  const viewer = await world.openScreen(await world.api.loginAs('VIEWER'));
  return { admin, operator, viewer, all: [admin, operator, viewer] as Screen[] };
}

test('FLEET-036 緊急停止の命令から 1000 ミリ秒たっても異常停止中にならなければ、送り直して、画面と管理者に知らせる', { timeout: 20000 }, async () => {
  // Given 車両Aは作業中である
  const id = 'A036';
  await givenVehicle({ id, status: VehicleStatus.RUNNING });
  const screens = await openScreens();
  // And 車両Aに緊急停止の命令を送った（Web から押した。きっかけで動きは変わらない）
  expect(await screens.operator.emit('manual_emergency_stop', { vehicleId: id })).toEqual({ ok: true });
  await world.vehicles.waitForCommand(id, (c) => c.action === 'EMERGENCY_STOP');
  const sentAt = Date.now();

  // When 緊急停止の命令から 1000 ミリ秒たっても、車両Aが異常停止中にならない
  // Then 車両Aに緊急停止の命令がもう一度送られ、そのあとも異常停止中になるまで 1000 ミリ秒ごとに送られる
  await pause(RETRY_MS - 300);
  expect(estopsTo(id)).toBe(1); // 1000 ミリ秒たつ前には送り直さない
  await eventually(() => expect(estopsTo(id)).toBe(2), RETRY_MS);
  expect(Date.now() - sentAt).toBeGreaterThanOrEqual(RETRY_MS - 100);
  await eventually(() => expect(estopsTo(id)).toBe(3), RETRY_MS + SLACK_MS);

  // And 車両Aの記録に、異常として「車両 車両A に緊急停止が届いていません」が残る（送り直すたびには増えない）
  expect(await logsOf(id)).toEqual([
    { level: LogLevel.ERROR, message: 'Webから緊急停止を指示しました（操作: tanaka）' },
    { level: LogLevel.ERROR, message: undeliveredText(id) },
  ]);

  // And 画面に「車両 車両A に緊急停止が届いていません」が大きく出る（運行管理システムを開いている全員に、赤い帯の一覧が届く）
  for (const s of screens.all) {
    expect(await s.waitForEvent<Band>('estop:undelivered', bandShows(id))).toEqual({ vehicles: [{ vehicleId: id, text: undeliveredText(id) }] });
  }
  // あとから開いた画面にも、つないだときに今の一覧が届く
  const later = await world.openScreen(await world.api.loginAs('OPERATOR', 'オペ花子'));
  expect(await later.waitForEvent<Band>('estop:undelivered', bandShows(id))).toEqual({ vehicles: [{ vehicleId: id, text: undeliveredText(id) }] });

  // And 管理者アカウントのベルに「車両 車両A に緊急停止が届いていません」が出る（各自の通知の設定で切っていても出る）
  expect(await screens.admin.waitForEvent<Notice>('notice:new', (n) => n.vehicleId === id)).toMatchObject({ level: 'ERROR', text: undeliveredText(id), vehicleId: id, always: true });
  // 管理者でない人のベルには出ない
  expect(screens.operator.eventsNamed('notice:new')).toEqual([]);
  expect(screens.viewer.eventsNamed('notice:new')).toEqual([]);

  // 後片付け：車両Aを異常停止中にして、送り直しを止める（次のテストに持ち越さない）
  await world.vehicles.telemetry(id, { status: 'ERROR' });
  await eventually(async () => expect(await logsOf(id)).toContainEqual({ level: LogLevel.INFO, message: `車両 ${id} に緊急停止が届きました` }));
});

test('FLEET-037 緊急停止が届いて異常停止中になったら、送り直しをやめ、画面と管理者への知らせを消す', { timeout: 20000 }, async () => {
  // Given 車両Aに緊急停止の命令を 1000 ミリ秒ごとに送り直している
  const id = 'A037';
  await givenVehicle({ id, status: VehicleStatus.RUNNING });
  const screens = await openScreens();
  expect(await screens.operator.emit('manual_emergency_stop', { vehicleId: id })).toEqual({ ok: true });
  const notice = await screens.admin.waitForEvent<Notice>('notice:new', (n) => n.vehicleId === id, RETRY_MS + SLACK_MS * 2);
  await eventually(() => expect(estopsTo(id)).toBe(2));

  // When 車両Aから、状態は異常停止中だという定期報告が届く
  await world.vehicles.telemetry(id, { status: 'ERROR' });

  // Then 画面の「車両 車両A に緊急停止が届いていません」と、管理者アカウントのベルの知らせが消える
  for (const s of screens.all) await s.waitForEvent<Band>('estop:undelivered', (b) => b.vehicles.length === 0);
  expect(await screens.admin.waitForEvent<{ key: string }>('notice:clear')).toEqual({ key: notice.key });
  expect(screens.operator.eventsNamed('notice:clear')).toEqual([]);
  // And 車両Aの記録に、お知らせとして「車両 車両A に緊急停止が届きました」が残る
  await eventually(async () => expect((await logsOf(id)).at(-1)).toEqual({ level: LogLevel.INFO, message: `車両 ${id} に緊急停止が届きました` }));
  // And 緊急停止の命令の送り直しが止まる（1000 ミリ秒より長く待っても増えない）
  const sent = estopsTo(id);
  await pause(RETRY_MS + SLACK_MS);
  expect(estopsTo(id)).toBe(sent);
  expect((await testDb().vehicle.findUniqueOrThrow({ where: { id } })).status).toBe(VehicleStatus.ERROR);
});

test('FLEET-037 緊急停止の知らせ（車両からの異常）が届いたときも、送り直しをやめ、知らせを消す', { timeout: 20000 }, async () => {
  const id = 'A037-emergency';
  await givenVehicle({ id, status: VehicleStatus.RUNNING });
  const screens = await openScreens();
  expect(await screens.operator.emit('manual_emergency_stop', { vehicleId: id })).toEqual({ ok: true });
  const notice = await screens.admin.waitForEvent<Notice>('notice:new', (n) => n.vehicleId === id, RETRY_MS + SLACK_MS * 2);

  await world.vehicles.emergency(id, { code: 'WEB_ESTOP', reason: 'Webからの緊急停止' });

  expect(await screens.admin.waitForEvent<{ key: string }>('notice:clear')).toEqual({ key: notice.key });
  await screens.viewer.waitForEvent<Band>('estop:undelivered', (b) => b.vehicles.length === 0);
  await eventually(async () => expect((await logsOf(id)).at(-1)).toEqual({ level: LogLevel.INFO, message: `車両 ${id} に緊急停止が届きました` }));
  const sent = estopsTo(id);
  await pause(RETRY_MS + SLACK_MS);
  expect(estopsTo(id)).toBe(sent);
});

test('SAFETY-057 通信断の車両も緊急停止でき、車両が異常停止中を知らせてくるまで命令を送り続ける', { timeout: 20000 }, async () => {
  // Given オペレーター「tanaka」がログインしている
  const tanaka = await world.api.loginAs('OPERATOR', 'tanaka');
  const screen = await world.openScreen(tanaka);
  // And 運行管理システムは車両との通信網につながっている（backend を立てたときから）
  // And AGV-01 は通信断である
  const id = 'A057';
  await givenVehicle({ id, name: '1号機', status: VehicleStatus.OFFLINE, lastHeartbeat: new Date(Date.now() - 60000) });

  // When 「tanaka」が AGV-01 を緊急停止する
  //   確認を求めず、「1号機 に緊急停止を送信しました」と知らせるのは端末（frontend の shared/store/estopOffline.test.ts）。
  //   運行管理システムは受け付けて、送ったと返す
  expect(await screen.emit('manual_emergency_stop', { vehicleId: id })).toEqual({ ok: true });

  // Then 運行管理システムから AGV-01 に緊急停止の命令が送られる
  await world.vehicles.waitForCommand(id, (c) => c.action === 'EMERGENCY_STOP');
  // And AGV-01 の記録に、異常として「Webから緊急停止を指示しました（操作: tanaka）」が残る
  expect((await logsOf(id))[0]).toEqual({ level: LogLevel.ERROR, message: 'Webから緊急停止を指示しました（操作: tanaka）' });
  // And 運行管理システムは、AGV-01 に解除待ちの緊急停止があると覚える
  //   覚えていることは、異常以外を知らせてきても異常停止中のままにすること（FLEET-009）で外から分かるが、ここでは送り直しで確かめる
  // And AGV-01 が異常停止中だと知らせてくるまで、1000 ミリ秒ごとに緊急停止の命令を送り直す（FLEET-036・037）
  await eventually(() => expect(estopsTo(id)).toBe(3), RETRY_MS * 2 + SLACK_MS * 2);
  expect(await logsOf(id)).toContainEqual({ level: LogLevel.ERROR, message: undeliveredText(id) });

  // 通信が戻って異常停止中を知らせてきたら、送り直しをやめる（通信断から戻した記録も残る）
  await world.vehicles.telemetry(id, { status: 'ERROR' });
  await eventually(async () => expect(await logsOf(id)).toContainEqual({ level: LogLevel.INFO, message: `車両 ${id} に緊急停止が届きました` }));
  const sent = estopsTo(id);
  await pause(RETRY_MS + SLACK_MS);
  expect(estopsTo(id)).toBe(sent);
});

test('SAFETY-057 通信断の車両を緊急停止すると、解除待ちの緊急停止を覚え、異常以外を知らせてきても異常停止中のままにする', { timeout: 20000 }, async () => {
  const tanaka = await world.api.loginAs('OPERATOR', 'tanaka');
  const screen = await world.openScreen(tanaka);
  const id = 'A057-latch';
  await givenVehicle({ id, status: VehicleStatus.OFFLINE, lastHeartbeat: new Date(Date.now() - 60000) });
  expect(await screen.emit('manual_emergency_stop', { vehicleId: id })).toEqual({ ok: true });
  await world.vehicles.waitForCommand(id, (c) => c.action === 'EMERGENCY_STOP');

  // 通信が戻り、異常停止中になったあと、待機中を知らせてきても、解除するまで異常停止中のまま（解除待ちを覚えている）
  await world.vehicles.telemetry(id, { status: 'ERROR' });
  await eventually(async () => expect((await testDb().vehicle.findUniqueOrThrow({ where: { id } })).status).toBe(VehicleStatus.ERROR));
  await world.vehicles.telemetry(id, { status: 'IDLE' });
  await eventually(async () => expect(await logsOf(id)).toContainEqual(expect.objectContaining({ message: expect.stringContaining('解除するまで異常停止中のままにします') })));
  expect((await testDb().vehicle.findUniqueOrThrow({ where: { id } })).status).toBe(VehicleStatus.ERROR);
});
