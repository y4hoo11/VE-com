// spec/safety/emergency-stop.feature の SAFETY-014（車両との通信網につながっていないときの緊急停止）のシナリオのテスト。
// 外の窓口だけを通す（docs/architecture.md の 16.1）。運行管理システムとブローカーの間に門を置いて切る（test/support/brokerLink.ts）ので、
// ほかの安全のテスト（emergency.test.ts）とファイルを分けた。
//   - 「1号機 の緊急停止: 」までは端末が付ける（frontend の shared/store/store.ts の estop）。運行管理システムが返すのは、そのあとの文
//   - 送り直しの命令は、つながっていない間は運行管理システムの MQTT の接続が覚えておき、つながり直したときに送る
import { expect, test } from 'vitest';
import { LogLevel, VehicleStatus } from '@prisma/client';
import { eventually, givenVehicle, setupScenario, testDb } from '../../support';

const world = setupScenario({ brokerLink: true });

/** 緊急停止の命令を送り直す間 [ms]（FLEET-036） */
const RETRY_MS = 1000;
const SLACK_MS = 600;

const estopsTo = (id: string) => world.vehicles.commandsFor(id).filter((c) => c.action === 'EMERGENCY_STOP').length;
const logsOf = async (id: string) =>
  (await testDb().vehicleLog.findMany({ where: { vehicleId: id }, orderBy: { id: 'asc' } })).map((l) => ({ level: l.logLevel, message: l.message }));
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

type Band = { vehicles: { vehicleId: string; text: string }[] };
type Notice = { key: string; level: string; text: string; vehicleId: string | null; always: boolean };

test('SAFETY-014 車両との通信網につながっていないときに緊急停止すると、まだ届いていないと知らせ、1000 ミリ秒たっても異常停止中にならなければ、送り直して画面と管理者に知らせる', { timeout: 30000 }, async () => {
  // Background：AGV-01（表示名「1号機」）が登録されている。Given AGV-01 は作業中である
  const id = 'A014';
  await givenVehicle({ id, name: '1号機', status: VehicleStatus.RUNNING });
  // Given オペレーター「tanaka」がログインしている（管理者もログインしている）
  const tanaka = await world.openScreen(await world.api.loginAs('OPERATOR', 'tanaka'));
  const admin = await world.openScreen(await world.api.loginAs('ADMIN'));
  // And 運行管理システムは車両との通信網につながっていない
  await world.brokerLink.cut();
  // And 「tanaka」には、車両との通信網と切れていることが示されている
  await tanaka.waitForEvent<{ mqtt: boolean }>('system:status', (s) => s.mqtt === false);

  // When 「tanaka」が AGV-01 を緊急停止する
  // Then 「tanaka」に「1号機 の緊急停止: 車両との通信網につながっていないため、停止命令がまだ車両に届いていません」と知らせる
  expect(await tanaka.emit('manual_emergency_stop', { vehicleId: id })).toEqual({ ok: false, error: '車両との通信網につながっていないため、停止命令がまだ車両に届いていません' });
  // And AGV-01 の記録に、異常として「Webから緊急停止を指示しました（操作: tanaka）」が残る
  await eventually(async () => expect((await logsOf(id))[0]).toEqual({ level: LogLevel.ERROR, message: 'Webから緊急停止を指示しました（操作: tanaka）' }));

  // And 緊急停止してから 1000 ミリ秒たっても AGV-01 が異常停止中にならないので、異常停止中になるまで 1000 ミリ秒ごとに緊急停止の命令が送り直される（FLEET-036）
  // And 画面と管理者アカウントのベルに、AGV-01 に緊急停止が届いていないことが出る（FLEET-036）
  const text = `車両 ${id} に緊急停止が届いていません`;
  expect(await tanaka.waitForEvent<Band>('estop:undelivered', (b) => b.vehicles.length > 0, RETRY_MS + SLACK_MS * 2)).toEqual({ vehicles: [{ vehicleId: id, text }] });
  const notice = await admin.waitForEvent<Notice>('notice:new', (n) => n.vehicleId === id);
  expect(notice).toMatchObject({ level: 'ERROR', text, always: true });
  expect(await logsOf(id)).toContainEqual({ level: LogLevel.ERROR, message: text });
  // つながっていない間は、車両には届かない
  expect(estopsTo(id)).toBe(0);
  await pause(RETRY_MS);

  // 車両との通信網につながり直すと、送り直した命令が届き、そのあとも 1000 ミリ秒ごとに届く
  await world.brokerLink.restore();
  await eventually(() => expect(estopsTo(id)).toBeGreaterThanOrEqual(2), RETRY_MS + SLACK_MS);
  const afterRestore = estopsTo(id);
  await eventually(() => expect(estopsTo(id)).toBe(afterRestore + 1), RETRY_MS + SLACK_MS);

  // And 車両との通信網につながり直して、AGV-01 から状態は異常停止中だという定期報告が届いたら、送り直しが止まる（FLEET-037）
  await world.vehicles.telemetry(id, { status: 'ERROR' });
  // And そのとき、画面と管理者アカウントのベルの知らせが消える（FLEET-037）
  await tanaka.waitForEvent<Band>('estop:undelivered', (b) => b.vehicles.length === 0);
  expect(await admin.waitForEvent<{ key: string }>('notice:clear')).toEqual({ key: notice.key });
  await eventually(async () => expect(await logsOf(id)).toContainEqual({ level: LogLevel.INFO, message: `車両 ${id} に緊急停止が届きました` }));
  const sent = estopsTo(id);
  await pause(RETRY_MS + SLACK_MS);
  expect(estopsTo(id)).toBe(sent);
});
