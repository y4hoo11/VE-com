// 一時停止の見回り（pauseWatch）の単体テスト。時計を偽物にして、10 分の境目を確かめる。
// 外から見た動き（車両の記録・オペレーターと管理者のベル）は、backend/test/scenarios/remote-operation/vehicle-command-pause.test.ts が確かめる
import { expect, test } from 'vitest';
import { PAUSE_WARN_AFTER_MS, makePauseWatch } from './pauseWatch';
import type { RemoteLogEvent } from './ports';

const MINUTE_MS = 60 * 1000;

function world() {
  let now = Date.UTC(2026, 11, 19, 9, 0, 0);
  const logs: { vehicleId: string; event: RemoteLogEvent }[] = [];
  const notices: string[] = [];
  const watch = makePauseWatch({
    vehicles: { findName: async (id) => (id === 'AGV-01' ? '1号機' : null) },
    vehicleLog: { record: async (vehicleId, event) => void logs.push({ vehicleId, event }) },
    notices: { pauseTooLong: (vehicleId, name) => void notices.push(`${vehicleId}:${name}`) },
    clock: { now: () => new Date(now) },
    logger: { info: () => {}, warn: () => {}, error: () => {} },
  });
  return { watch, logs, notices, advance: (ms: number) => (now += ms) };
}

test('REMOTE-072 一時停止を送ってから 10 分たっても再開を送っていなければ、1回だけ警告を記録し、オペレーターと管理者に知らせる', async () => {
  const w = world();
  w.watch.paused('AGV-01');
  w.advance(PAUSE_WARN_AFTER_MS - 1);
  await w.watch.check();
  expect(w.logs).toEqual([]);

  w.advance(1);
  await w.watch.check();
  expect(w.logs).toEqual([{ vehicleId: 'AGV-01', event: { kind: 'PAUSE_TOO_LONG', vehicleName: '1号機' } }]);
  expect(w.notices).toEqual(['AGV-01:1号機']);

  // そのあと再開を送らないまま 60 分たっても、同じ警告は増えない。もう一度一時停止を送っても増えない
  w.advance(60 * MINUTE_MS);
  w.watch.paused('AGV-01');
  await w.watch.check();
  expect(w.logs).toHaveLength(1);
  expect(w.notices).toHaveLength(1);
});

test('REMOTE-072 一時停止のまま、もう一度一時停止を送っても、最初に送ってから 10 分で警告する', async () => {
  const w = world();
  w.watch.paused('AGV-01');
  w.advance(5 * MINUTE_MS);
  w.watch.paused('AGV-01');
  w.advance(5 * MINUTE_MS);
  await w.watch.check();
  expect(w.logs).toHaveLength(1);
});

test('REMOTE-073 一時停止を送ってから 10 分たつ前に再開を送ったら、一時停止の警告は出さない', async () => {
  const w = world();
  w.watch.paused('AGV-01');
  w.advance(9 * MINUTE_MS);
  w.watch.resumed('AGV-01');
  w.advance(10 * MINUTE_MS);
  await w.watch.check();
  expect(w.logs).toEqual([]);
  expect(w.notices).toEqual([]);
});

test('表示名が分からなければ（未登録）、車両 ID で書く', async () => {
  const w = world();
  w.watch.paused('AGV-09');
  w.advance(PAUSE_WARN_AFTER_MS);
  await w.watch.check();
  expect(w.logs).toEqual([{ vehicleId: 'AGV-09', event: { kind: 'PAUSE_TOO_LONG', vehicleName: 'AGV-09' } }]);
});
