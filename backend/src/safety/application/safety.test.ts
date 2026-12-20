// 安全の application の単体テスト（ポートを偽物に差し替える）。外から見た動きは backend/test/scenarios/safety・fleet-monitoring が確かめる
import { describe, expect, test } from 'vitest';
import type { VehicleStatus } from '@ve-con/domain';
import { makeEmergencyLatch } from './emergencyLatch';
import { makeReleaseEmergency } from './releaseEmergency';
import { makeReportEmergency } from './reportEmergency';
import { makeRequestEmergencyStop } from './requestEmergencyStop';
import type { SafetyEvent } from './events';
import type { EmergencyCauseStore, EmergencyHistory, SafetyLogEvent } from './ports';

const NOW = new Date(Date.UTC(2026, 11, 2, 12, 0, 0));
const minutesAgo = (m: number) => new Date(NOW.getTime() - m * 60000);

function world(opts: { status?: VehicleStatus | null; pendingMove?: boolean | null; connected?: boolean; history?: Partial<EmergencyHistory> } = {}) {
  const trace: string[] = [];
  let status: VehicleStatus | null = opts.status === undefined ? 'ERROR' : opts.status;
  const causes = new Map<string, ReadonlySet<string>>();
  const store: EmergencyCauseStore = { get: (id) => causes.get(id), set: (id, c) => void causes.set(id, c), delete: (id) => void causes.delete(id) };
  const historyCalls: Date[] = [];
  const history: EmergencyHistory = {
    lastReleaseAt: async () => null,
    errorsSince: async (_id, since) => (historyCalls.push(since), []),
    ...opts.history,
  };
  const latch = makeEmergencyLatch({ store, history, clock: { now: () => NOW } });
  const events: SafetyEvent[] = [];
  const logs: SafetyLogEvent[] = [];
  const deps = {
    latch,
    vehicles: {
      findStatus: async () => status,
      markEmergency: async () => (trace.push('markEmergency'), status !== null && ((status = 'ERROR'), true)),
      releaseIfInEmergency: async () => {
        trace.push('release');
        if (status !== 'ERROR') return false;
        status = 'IDLE';
        return true;
      },
    },
    commands: {
      isConnected: () => opts.connected ?? true,
      emergencyStop: () => void trace.push('EMERGENCY_STOP'),
      pause: () => void trace.push('PAUSE'),
      clearEmergency: () => void trace.push('CLEAR_EMERGENCY'),
    },
    pendingMoves: { pendingMove: () => (opts.pendingMove === undefined ? null : opts.pendingMove) },
    vehicleLog: {
      write: async (vehicleId: string, event: SafetyLogEvent) => {
        trace.push(`log:${event.kind}`);
        logs.push(event);
        return { id: '1', vehicleId, level: 'INFO' as const, message: event.kind, timestamp: NOW };
      },
    },
    events: { publish: (list: readonly SafetyEvent[]) => list.forEach((e) => (trace.push(`event:${e.type}`), events.push(e))) },
    logger: { info: () => {}, warn: () => void trace.push('warn'), error: () => {} },
    // 緊急停止の送り直し（estopRetry.test.ts が確かめる）
    retry: { sent: () => {}, stopped: async () => {} },
  };
  return { trace, deps, latch, causes, events, logs, historyCalls, setStatus: (s: VehicleStatus) => (status = s) };
}

describe('ラッチ（emergencyLatch）', () => {
  test('届いた原因を覚え、Web からの緊急停止はすぐラッチ。異常以外が届いても、ラッチする原因は残す（FLEET-009）', async () => {
    const { latch, causes } = world();
    latch.record('A', 'LOCALIZATION_LOST');
    expect(latch.hasLatched('A')).toBe(false);
    expect(await latch.allowsRecovery('A')).toBe(true);
    latch.recordWebEstop('A');
    expect(latch.hasLatched('A')).toBe(true);
    expect(await latch.allowsRecovery('A')).toBe(false);
    latch.forgetRecovered('A');
    expect(latch.hasLatched('A')).toBe(true);
    expect([...causes.get('A')!]).toEqual(['WEB_ESTOP']);
    latch.release('A');
    latch.record('A', 'LIDAR_FAIL');
    latch.forgetRecovered('A');
    expect(causes.get('A')).toBeUndefined();
  });

  test('解除で忘れるのはラッチする原因だけ。全部消えたら車両ごと忘れる', async () => {
    const { latch, causes } = world();
    latch.record('A', 'BLOCKED');
    latch.record('A', undefined);
    latch.release('A');
    expect([...causes.get('A')!]).toEqual(['BLOCKED']);
    latch.record('B', 'ESTOP_BUTTON');
    latch.release('B');
    expect(causes.has('B')).toBe(false);
    latch.release('C'); // 覚えていない車両は何もしない
    expect(causes.has('C')).toBe(false);
  });

  test('覚えていなければ、10分前からの記録を読み直して覚える（ラッチの有無はメモリだけを見る）', async () => {
    const { latch, causes, historyCalls } = world({
      history: { lastReleaseAt: async () => minutesAgo(2), errorsSince: async (_id, since) => (historyCalls.push(since), [{ code: 'COMM_LOST', at: minutesAgo(3) }, { code: 'WEB_ESTOP', at: minutesAgo(3) }]) },
    });
    expect(latch.hasLatched('A')).toBe(false);
    expect(await latch.allowsRecovery('A')).toBe(true);
    expect(historyCalls).toEqual([minutesAgo(10)]);
    expect([...causes.get('A')!]).toEqual(['COMM_LOST']);
    // 2回目は覚えた原因で答える（読み直さない）
    await latch.allowsRecovery('A');
    expect(historyCalls).toHaveLength(1);
  });

  test('記録から何も分からなければ、許さず、覚えもしない', async () => {
    const { latch, causes } = world();
    expect(await latch.allowsRecovery('A')).toBe(false);
    expect(causes.has('A')).toBe(false);
  });
});

describe('車両からの緊急停止（reportEmergency）', () => {
  test('原因を覚え、異常停止中にし、記録を書いてから、状態と記録を知らせる', async () => {
    const w = world({ status: 'RUNNING' });
    await makeReportEmergency(w.deps)({ vehicleId: 'A', reason: '障害物', code: 'BLOCKED', source: 'mission', raw: { code: 'BLOCKED' } });
    expect(w.trace).toEqual(['markEmergency', 'log:EMERGENCY_REPORTED', 'event:EmergencyReported', 'event:VehicleLogWritten']);
    expect(w.events[0]).toEqual({ type: 'EmergencyReported', vehicleId: 'A', reason: '障害物', code: 'BLOCKED', source: 'mission' });
    expect(w.logs[0]).toEqual({ kind: 'EMERGENCY_REPORTED', reason: '障害物', details: { code: 'BLOCKED' } });
    expect(await w.latch.allowsRecovery('A')).toBe(true);
  });

  test('未登録の車両は、原因だけ覚えて記録しない（code が文字でなければ原因は空で知らせる）', async () => {
    const w = world({ status: null });
    await makeReportEmergency(w.deps)({ vehicleId: 'A', reason: 'x', code: 5, source: null, raw: {} });
    expect(w.trace).toEqual(['markEmergency', 'warn']);
    expect(w.latch.hasLatched('A')).toBe(true);
  });

  test('code が文字でなければ、画面には原因を空で知らせる', async () => {
    const w = world({ status: 'RUNNING' });
    await makeReportEmergency(w.deps)({ vehicleId: 'A', reason: 'x', code: 5, source: null, raw: {} });
    expect(w.events[0]).toMatchObject({ code: null });
  });
});

describe('Web からの緊急停止（requestEmergencyStop）', () => {
  test('命令を送り、すぐラッチし、手動操縦を止めるイベントを記録より先に送る', async () => {
    const w = world({ status: 'RUNNING' });
    expect(await makeRequestEmergencyStop(w.deps)({ vehicleId: 'A', actorName: '花子' })).toEqual({ kind: 'sent', connected: true });
    expect(w.trace).toEqual(['EMERGENCY_STOP', 'event:EmergencyStopSent', 'log:WEB_ESTOP', 'event:VehicleLogWritten']);
    expect(w.latch.hasLatched('A')).toBe(true);
    expect(w.logs).toEqual([{ kind: 'WEB_ESTOP', actorName: '花子' }]);
  });

  test('未登録の車両には送らない。つながっていなければそう返す', async () => {
    const w = world({ status: null });
    expect(await makeRequestEmergencyStop(w.deps)({ vehicleId: 'A', actorName: 'x' })).toEqual({ kind: 'refused', reason: 'VEHICLE_NOT_FOUND' });
    expect(w.trace).toEqual([]);
    const off = world({ status: 'IDLE', connected: false });
    expect(await makeRequestEmergencyStop(off.deps)({ vehicleId: 'A', actorName: 'x' })).toEqual({ kind: 'sent', connected: false });
  });
});

describe('緊急状態の解除（releaseEmergency）', () => {
  test('やりかけの移動があるか分からなければ、一時停止 → 解除 → ラッチを忘れる → 待機中 → 記録', async () => {
    const w = world();
    w.latch.record('A', 'ESTOP_BUTTON');
    w.latch.record('A', 'LOCALIZATION_LOST');
    expect(await makeReleaseEmergency(w.deps)({ vehicleId: 'A', role: 'OPERATOR', actorName: '太郎' })).toEqual({ kind: 'released', held: true, connected: true });
    expect(w.trace).toEqual(['PAUSE', 'CLEAR_EMERGENCY', 'release', 'event:EmergencyReleased', 'log:RELEASED', 'event:VehicleLogWritten']);
    expect(w.logs).toEqual([{ kind: 'RELEASED', held: true, actorName: '太郎' }]);
    expect(w.latch.hasLatched('A')).toBe(false);
    expect([...w.causes.get('A')!]).toEqual(['LOCALIZATION_LOST']);
  });

  test('やりかけの移動が無いと分かっていれば、一時停止を送らない', async () => {
    const w = world({ pendingMove: false });
    expect(await makeReleaseEmergency(w.deps)({ vehicleId: 'A', role: 'ADMIN', actorName: 'x' })).toEqual({ kind: 'released', held: false, connected: true });
    expect(w.trace[0]).toBe('CLEAR_EMERGENCY');
  });

  test('読んだあとに車両が異常停止中でなくなっていたら、待機中に書き換えず、画面にも知らせない（記録は残す）', async () => {
    const w = world();
    w.deps.vehicles.releaseIfInEmergency = async () => (w.trace.push('release'), false);
    await makeReleaseEmergency(w.deps)({ vehicleId: 'A', role: 'OPERATOR', actorName: 'x' });
    expect(w.trace).toEqual(['PAUSE', 'CLEAR_EMERGENCY', 'release', 'log:RELEASED', 'event:VehicleLogWritten']);
  });

  test('閲覧者・車両IDが無い・未登録・異常停止中でないときは、何も送らない', async () => {
    const cases = [
      [{ role: 'VIEWER', vehicleId: 'A' }, 'ERROR', 'VIEWER_CANNOT_RELEASE'],
      [{ role: 'OPERATOR', vehicleId: undefined }, 'ERROR', 'NO_VEHICLE_ID'],
      [{ role: 'OPERATOR', vehicleId: 'A' }, null, 'VEHICLE_NOT_FOUND'],
      [{ role: 'OPERATOR', vehicleId: 'A' }, 'IDLE', 'NOT_IN_EMERGENCY'],
    ] as const;
    for (const [input, status, reason] of cases) {
      const w = world({ status });
      expect(await makeReleaseEmergency(w.deps)({ ...input, actorName: 'x' })).toEqual({ kind: 'refused', reason });
      expect(w.trace).toEqual([]);
    }
  });
});
