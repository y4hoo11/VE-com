// 緊急停止の送り直し（estopRetry）の単体テスト。時計を偽物にして、1000 ミリ秒の境目を確かめる。
// 外から見た動き（車両に届く命令・記録・画面の帯・管理者のベル）は、backend/test/scenarios/fleet-monitoring/vehicle-status-estop-retry.test.ts が確かめる
import { describe, expect, test } from 'vitest';
import type { VehicleStatus } from '@ve-con/domain';
import { ESTOP_RETRY_MS, makeEstopRetry } from './estopRetry';
import type { SafetyEvent } from './events';
import type { SafetyLogEvent } from './ports';

function world(statuses: Record<string, VehicleStatus | null | Error> = {}, beforeWrite?: (event: SafetyLogEvent) => Promise<void>) {
  let now = Date.UTC(2026, 11, 19, 9, 0, 0);
  const sent: string[] = [];
  const logs: SafetyLogEvent[] = [];
  const events: SafetyEvent[] = [];
  const retry = makeEstopRetry({
    commands: { isConnected: () => true, emergencyStop: (id) => void sent.push(id), pause: () => {}, clearEmergency: () => {} },
    vehicles: {
      findStatus: async (id) => {
        const s = statuses[id];
        if (s instanceof Error) throw s;
        return s === undefined ? 'RUNNING' : s;
      },
    },
    vehicleLog: {
      write: async (vehicleId, event) => {
        await beforeWrite?.(event);
        logs.push(event);
        return { id: String(logs.length), vehicleId, level: 'INFO' as const, message: event.kind, timestamp: new Date(now) };
      },
    },
    events: { publish: (list) => void events.push(...list) },
    clock: { now: () => new Date(now) },
    logger: { info: () => {}, warn: () => {}, error: () => {} },
  });
  const notices = () => events.filter((e) => e.type !== 'VehicleLogWritten');
  return { retry, sent, logs, notices, advance: (ms: number) => (now += ms) };
}

describe('FLEET-036 緊急停止の命令から 1000 ミリ秒たっても異常停止中にならなければ、送り直して知らせる', () => {
  test('FLEET-036 999 ミリ秒では送り直さず、1000 ミリ秒で送り直し、そのあとも 1000 ミリ秒ごとに送る。記録と知らせは1回目だけ', async () => {
    const w = world();
    w.retry.sent('A');
    w.advance(ESTOP_RETRY_MS - 1);
    await w.retry.check();
    expect(w.sent).toEqual([]);
    expect(w.retry.undelivered()).toEqual([]);

    w.advance(1);
    await w.retry.check();
    expect(w.sent).toEqual(['A']);
    expect(w.logs).toEqual([{ kind: 'ESTOP_UNDELIVERED', vehicleId: 'A' }]);
    expect(w.notices()).toEqual([{ type: 'EstopUndelivered', vehicleId: 'A', undelivered: ['A'] }]);
    expect(w.retry.undelivered()).toEqual(['A']);

    // 次は、送り直してから 1000 ミリ秒後
    w.advance(ESTOP_RETRY_MS - 1);
    await w.retry.check();
    expect(w.sent).toEqual(['A']);
    w.advance(1);
    await w.retry.check();
    w.advance(ESTOP_RETRY_MS);
    await w.retry.check();
    expect(w.sent).toEqual(['A', 'A', 'A']);
    // 記録と、帯・ベルへの知らせは増えない
    expect(w.logs).toHaveLength(1);
    expect(w.notices()).toHaveLength(1);
  });

  test('FLEET-036 送り直している車両にもう一度緊急停止をかけたら、送った時刻から数え直す（知らせは出したまま）', async () => {
    const w = world();
    w.retry.sent('A');
    w.advance(ESTOP_RETRY_MS);
    await w.retry.check();
    w.advance(500);
    w.retry.sent('A');
    w.advance(ESTOP_RETRY_MS - 1);
    await w.retry.check();
    expect(w.sent).toEqual(['A']);
    expect(w.retry.undelivered()).toEqual(['A']);
  });
});

describe('FLEET-037 異常停止中になったら、送り直しをやめ、知らせを消す', () => {
  test('FLEET-037 送り直していたら、送り直しをやめ、お知らせとして記録し、帯とベルの知らせを消す', async () => {
    const w = world();
    w.retry.sent('A');
    w.retry.sent('B');
    w.advance(ESTOP_RETRY_MS);
    await w.retry.check();

    await w.retry.stopped('A');

    expect(w.logs.at(-1)).toEqual({ kind: 'ESTOP_DELIVERED', vehicleId: 'A' });
    expect(w.notices().at(-1)).toEqual({ type: 'EstopDelivered', vehicleId: 'A', undelivered: ['B'] });
    w.advance(ESTOP_RETRY_MS);
    await w.retry.check();
    expect(w.sent).toEqual(['A', 'B', 'B']);
  });

  test('1000 ミリ秒たつ前に異常停止中になったら、送り直さず、記録も知らせも出さない', async () => {
    const w = world();
    w.retry.sent('A');
    w.advance(ESTOP_RETRY_MS - 1);
    await w.retry.stopped('A');
    w.advance(ESTOP_RETRY_MS);
    await w.retry.check();
    expect(w.sent).toEqual([]);
    expect(w.logs).toEqual([]);
    expect(w.notices()).toEqual([]);
  });

  test('送っていない車両が異常停止中を知らせても、何もしない', async () => {
    const w = world();
    await w.retry.stopped('A');
    expect(w.logs).toEqual([]);
    expect(w.notices()).toEqual([]);
  });

  test('届いていない記録を書いている間に届いたら、届いていない記録のあとに届いた記録を書き、帯とベルには出さない', async () => {
    // 届いていない記録を書き始めたところで、車両から異常停止中が届く
    let stopping: Promise<void> | undefined;
    const w = world({}, async (event) => {
      if (event.kind === 'ESTOP_UNDELIVERED') stopping = w.retry.stopped('A');
    });
    w.retry.sent('A');
    w.advance(ESTOP_RETRY_MS);
    await w.retry.check();
    await stopping;
    expect(w.logs.map((l) => l.kind)).toEqual(['ESTOP_UNDELIVERED', 'ESTOP_DELIVERED']);
    expect(w.notices()).toEqual([{ type: 'EstopDelivered', vehicleId: 'A', undelivered: [] }]);
  });
});

describe('送り直す前に DB の車両の状態を見る', () => {
  test('DB の車両が異常停止中なら、届いたものとして送り直しをやめる（届いていない知らせはまだ出していないので、何も残さない）', async () => {
    const w = world({ A: 'ERROR' });
    w.retry.sent('A');
    w.advance(ESTOP_RETRY_MS);
    await w.retry.check();
    expect(w.sent).toEqual([]);
    expect(w.logs).toEqual([]);
    expect(w.retry.undelivered()).toEqual([]);
  });

  test('車両が消されていたら、黙って送り直しをやめる', async () => {
    const w = world({ A: null });
    w.retry.sent('A');
    w.advance(ESTOP_RETRY_MS);
    await w.retry.check();
    w.advance(ESTOP_RETRY_MS);
    await w.retry.check();
    expect(w.sent).toEqual([]);
    expect(w.logs).toEqual([]);
  });

  test('DB を読めなくても、送り直しは止めない', async () => {
    const w = world({ A: new Error('db down') });
    w.retry.sent('A');
    w.advance(ESTOP_RETRY_MS);
    await w.retry.check();
    expect(w.sent).toEqual(['A']);
    expect(w.retry.undelivered()).toEqual(['A']);
  });
});
