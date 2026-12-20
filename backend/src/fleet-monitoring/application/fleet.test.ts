// 車両の状態監視の application の単体テスト（ポートを偽物に差し替える）。外から見た動きは backend/test/scenarios/fleet-monitoring が確かめる
import { describe, expect, test } from 'vitest';
import type { VehicleStatus } from '@ve-con/domain';
import { makeReceiveTelemetry } from './receiveTelemetry';
import { makeDetectOffline } from './detectOffline';
import { makeVehicleDisconnected } from './vehicleDisconnected';
import { makeReportMapSwitch } from './reportMapSwitch';
import { makeManageVehicles } from './manageVehicles';
import type { FleetEvent } from './events';
import type { FleetLogEvent, FleetRepositories, FleetVehicles, TelemetryChange, TelemetryNewVehicle, TelemetryWriter, VehicleRecord } from './ports';

const NOW = new Date(Date.UTC(2026, 11, 2, 12, 0, 0));

const record = (over: Partial<VehicleRecord> = {}): VehicleRecord => ({
  id: 'A',
  name: '車両A',
  status: 'IDLE',
  batteryLevel: 80,
  currentX: 0,
  currentY: 0,
  currentTheta: 0,
  currentMapId: 'demo_map',
  lastHeartbeat: NOW,
  cameraUrl: null,
  camera2Url: null,
  createdAt: NOW,
  updatedAt: NOW,
  ...over,
});

function world(initial: VehicleStatus | null = 'IDLE') {
  const trace: string[] = [];
  const latched = new Set<string>();
  let current: VehicleRecord | null = initial ? record({ status: initial }) : null;
  const upserts: { change: unknown; create: unknown }[] = [];
  const repos: FleetRepositories = {
    vehicles: {
      lock: async () => (trace.push('lock'), current !== null),
      countActiveTasks: async () => 0,
      delete: async () => void trace.push('delete'),
    },
  };
  const uow = { run: <T>(work: (r: FleetRepositories) => Promise<T>) => (trace.push('tx'), work(repos)) };
  const events: FleetEvent[] = [];
  const logs: FleetLogEvent[] = [];
  const pending = new Map<string, boolean>();
  const paused = new Map<string, boolean>();
  const testOnline = new Set<string>();
  const vehicles = {
    findStatus: async () => (trace.push('read'), current?.status ?? null),
    upsertFromTelemetry: async (id: string, change: TelemetryChange, create: TelemetryNewVehicle) => {
      trace.push('upsert');
      upserts.push({ change, create });
      current = current ? record({ ...current, ...(change.status ? { status: change.status } : {}) }) : record({ id, status: create.status as VehicleStatus });
      return current;
    },
  } as unknown as FleetVehicles & TelemetryWriter;
  const deps = {
    uow,
    vehicles,
    pendingMoves: { set: (id: string, p: boolean) => void pending.set(id, p), get: (id: string) => pending.get(id) ?? null },
    paused: { set: (id: string, p: boolean) => void paused.set(id, p), get: (id: string) => paused.get(id) ?? null },
    testOnline: { set: (id: string, on: boolean) => void (on ? testOnline.add(id) : testOnline.delete(id)), list: () => [...testOnline] },
    emergency: { forgetRecovered: () => void trace.push('forget'), hasLatched: (id: string) => latched.has(id), stoppedReported: () => void trace.push('stopped') },
    vehicleLog: {
      write: async (vehicleId: string, event: FleetLogEvent) => {
        trace.push(`log:${event.kind}`);
        logs.push(event);
        return { id: '1', vehicleId, level: 'INFO' as const, message: event.kind, timestamp: NOW };
      },
    },
    events: { publish: (list: readonly FleetEvent[]) => list.forEach((e) => (trace.push(`event:${e.type}`), events.push(e))) },
    clock: { now: () => NOW },
  };
  return { trace, deps, events, logs, pending, paused, testOnline, upserts, vehicles, latched, get current() { return current; } };
}

describe('定期報告（receiveTelemetry）', () => {
  const receive = async (w: ReturnType<typeof world>, vehicleId: string, message: Record<string, unknown>, telemetry?: Record<string, unknown>) => {
    const t = makeReceiveTelemetry(w.deps);
    t.arrived(vehicleId, message);
    w.trace.push('|'); // ここまでが届いたその場、ここからが列の中
    await t.write({ vehicleId, message, telemetry });
  };

  test('異常以外が届いたら、届いたその場で原因を忘れ、やりかけの移動を覚える。列の中で、読んでから写し、写しを知らせ、状態が変わったら知らせる', async () => {
    const w = world('ERROR');
    await receive(w, 'A', { status: 'RUNNING', battery: 50, taskId: 'T1' }, { taskId: 'T1' });
    expect(w.trace).toEqual(['forget', '|', 'read', 'upsert', 'event:VehicleCopyChanged', 'event:VehicleStatusReported']);
    expect(w.pending.get('A')).toBe(true);
    expect(w.events[0]).toMatchObject({ type: 'VehicleCopyChanged', change: { id: 'A', status: 'RUNNING', telemetry: { taskId: 'T1' } } });
    expect(w.upserts[0].change).toMatchObject({ batteryLevel: 50, status: 'RUNNING', lastHeartbeat: NOW });
  });

  test('届いたその場ではメモリだけを触り、DB には触らない', () => {
    const w = world('ERROR');
    makeReceiveTelemetry(w.deps).arrived('A', { status: 'IDLE', taskId: null, goal: null, queued: 0 });
    expect(w.trace).toEqual(['forget']);
    expect(w.pending.get('A')).toBe(false);
  });

  test('一時停止中かを覚える。項目が無い報告では、前に覚えたものを変えない', () => {
    const w = world('RUNNING');
    const t = makeReceiveTelemetry(w.deps);
    t.arrived('A', { status: 'RUNNING' });
    expect(w.paused.get('A')).toBeUndefined();
    t.arrived('A', { status: 'RUNNING', paused: true });
    expect(w.paused.get('A')).toBe(true);
    t.arrived('A', { status: 'RUNNING' });
    expect(w.paused.get('A')).toBe(true);
    t.arrived('A', { status: 'RUNNING', paused: false });
    expect(w.paused.get('A')).toBe(false);
  });

  test('異常停止中が届いても原因は忘れない（緊急停止が届いたと安全に伝える。FLEET-037）。状態が変わらなければ知らせない', async () => {
    const w = world('ERROR');
    await receive(w, 'A', { status: 'ERROR' });
    expect(w.trace).toEqual(['stopped', '|', 'read', 'upsert', 'event:VehicleCopyChanged']);
  });

  test('FLEET-009 解除の操作が要る異常を覚えていれば、異常以外が届いても異常停止中のままにし、続けて届いても記録は1回だけ', async () => {
    const w = world('ERROR');
    w.latched.add('A');
    const t = makeReceiveTelemetry(w.deps);
    for (const status of ['IDLE', 'IDLE']) {
      t.arrived('A', { status });
      await t.write({ vehicleId: 'A', message: { status }, telemetry: undefined });
    }
    expect(w.current?.status).toBe('ERROR');
    expect(w.upserts.map((u) => (u.change as { status?: unknown }).status)).toEqual([undefined, undefined]);
    expect(w.logs).toEqual([{ kind: 'KEPT_IN_EMERGENCY', vehicleName: '車両A' }]);
    expect(w.trace).not.toContain('event:VehicleStatusReported');
    // 解除されて異常以外が届いたら、そのまま写す。もう一度ラッチして異常以外が届けば、また記録に残す
    w.latched.delete('A');
    await t.write({ vehicleId: 'A', message: { status: 'IDLE' }, telemetry: undefined });
    expect(w.current?.status).toBe('IDLE');
  });

  test('通信断から戻したら、写しを知らせてから記録に残す', async () => {
    const w = world('OFFLINE');
    await receive(w, 'A', { status: 'IDLE', battery: 40 });
    // 異常以外の状態が届いたので、届いたその場で異常の原因を忘れる（forget）
    expect(w.trace).toEqual(['forget', '|', 'read', 'upsert', 'event:VehicleCopyChanged', 'log:BACK_ONLINE', 'event:VehicleLogWritten', 'event:VehicleStatusReported']);
    expect(w.current?.status).toBe('IDLE');
  });

  test('FLEET-005 通信断の車両に状態の無い報告が届いても、戻さず記録もしない', async () => {
    const w = world('OFFLINE');
    await receive(w, 'A', { battery: 40 });
    expect(w.trace).not.toContain('log:BACK_ONLINE');
    expect(w.current?.status).toBe('OFFLINE');
  });

  test.each([
    [150, 100],
    [-5, 0],
    [0, 0],
    [100, 100],
    [75, 75],
  ])('FLEET-081 電池 %s が届いたら、%s で保存する', async (sent, saved) => {
    const w = world('IDLE');
    await receive(w, 'A', { status: 'IDLE', battery: sent });
    expect(w.upserts[0].change).toMatchObject({ batteryLevel: saved });
  });

  test('FLEET-081 未登録の車両の電池も、0〜100 に丸めて登録する', async () => {
    const w = world(null);
    await receive(w, 'AGV-05', { battery: 150 });
    expect(w.upserts[0].create).toMatchObject({ batteryLevel: 100 });
  });

  test('FLEET-110 入っていない項目は、変えない（undefined で渡す）', async () => {
    const w = world('IDLE');
    await receive(w, 'A', { status: 'IDLE', battery: 88 });
    expect(w.upserts[0].change).toEqual({
      batteryLevel: 88,
      status: 'IDLE',
      currentX: undefined,
      currentY: undefined,
      currentTheta: undefined,
      currentMapId: undefined,
      lastHeartbeat: NOW,
    });
  });

  test('FLEET-083 状態の入っていない報告（車体の安全装置から）では、最後に届いた時刻を変えない', async () => {
    const w = world('IDLE');
    await receive(w, 'A', { battery: 70 });
    expect(w.upserts[0].change).toMatchObject({ batteryLevel: 70, lastHeartbeat: undefined });
  });

  test('FLEET-083 状態の入った報告が、列の中で状態の入っていない報告に置き換わって捨てられても、届いた時刻は書く', async () => {
    const w = world('IDLE');
    const t = makeReceiveTelemetry(w.deps);
    t.arrived('A', { status: 'IDLE', battery: 71 }); // 自律走行PC から（列で待つうちに捨てられる）
    t.arrived('A', { battery: 70 }); // 車体の安全装置から（これだけが列で走る）
    await t.write({ vehicleId: 'A', message: { battery: 70 }, telemetry: undefined });
    expect(w.upserts[0].change).toMatchObject({ batteryLevel: 70, lastHeartbeat: NOW });
    // 書いたら忘れる。次の状態の入っていない報告では、最後に届いた時刻を変えない
    await receive(w, 'A', { battery: 69 });
    expect(w.upserts[1].change).toMatchObject({ batteryLevel: 69, lastHeartbeat: undefined });
  });

  test('FLEET-083 知らない状態の値でも、状態の入った報告として最後に届いた時刻を今にする（状態は変えない）', async () => {
    const w = world('IDLE');
    await receive(w, 'A', { status: 'MANUAL' });
    expect(w.upserts[0].change).toMatchObject({ status: undefined, lastHeartbeat: NOW });
  });

  test('FLEET-083 異常停止中のままにした報告（状態は入っている）では、最後に届いた時刻を今にする', async () => {
    const w = world('ERROR');
    w.latched.add('A');
    await receive(w, 'A', { status: 'IDLE' });
    expect(w.upserts[0].change).toMatchObject({ status: undefined, lastHeartbeat: NOW });
  });

  test('未登録の車両は、届いた値で登録する（無いものは既定の値）', async () => {
    const w = world(null);
    await receive(w, 'AGV-05', { name: '5号機' });
    expect(w.upserts[0].create).toEqual({ name: '5号機', batteryLevel: 100, status: 'IDLE', currentX: 0, currentY: 0, currentTheta: 0, currentMapId: null, lastHeartbeat: NOW });
    expect(w.trace.at(-1)).toBe('event:VehicleStatusReported');
  });

  test('未登録の車両の status が文字でなくても、確かめずにそのまま渡す（DB が断る。前と同じ）', async () => {
    const w = world(null);
    await receive(w, 'AGV-06', { status: 5 });
    expect(w.upserts[0].create).toMatchObject({ status: 5 });
  });
});

describe('通信の途切れ（detectOffline）', () => {
  test('時計から5秒前を締め切りにし、テスト用にオンラインにした車両を除き、書き換えられた車両だけ知らせて記録する', async () => {
    const w = world();
    w.testOnline.add('T');
    const calls: unknown[] = [];
    w.vehicles.findStale = async (deadline, excluded) => (calls.push([deadline, excluded]), ['A', 'B']);
    w.vehicles.markOfflineIfStale = async (id) => id === 'A';
    await makeDetectOffline(w.deps)();
    expect(calls).toEqual([[new Date(NOW.getTime() - 5000), ['T']]]);
    expect(w.trace).toEqual(['event:VehicleCopyChanged', 'log:HEARTBEAT_LOST', 'event:VehicleLogWritten']);
    expect(w.events[0]).toEqual({ type: 'VehicleCopyChanged', change: { id: 'A', status: 'OFFLINE' } });
    expect(w.logs).toEqual([{ kind: 'HEARTBEAT_LOST', afterMs: 5000 }]);
  });
});

describe('接続が切れた（vehicleDisconnected）', () => {
  test('通信断のときは何もしない。ほかは（異常停止中も：FLEET-125）通信断にして記録する', async () => {
    const w = world();
    const keeps: unknown[] = [];
    let changed = false;
    w.vehicles.markOfflineUnless = async (_id, keep) => (keeps.push(keep), changed);
    await makeVehicleDisconnected(w.deps)('A');
    expect(w.trace).toEqual([]);
    changed = true;
    await makeVehicleDisconnected(w.deps)('A');
    expect(keeps[0]).toEqual(['OFFLINE']);
    expect(w.trace).toEqual(['event:VehicleCopyChanged', 'log:PC1_DISCONNECTED', 'event:VehicleLogWritten']);
  });
});

describe('地図の切り替えの結果（reportMapSwitch）', () => {
  test('知らない state・未登録の車両は車両の記録に残さず、開発者向けの記録に警告を残す。理由が無ければ null', async () => {
    const w = world();
    let exists = false;
    w.vehicles.exists = async () => exists;
    const warns: unknown[] = [];
    const logger = { info: () => {}, warn: (e: unknown) => void warns.push(e), error: () => {} };
    const report = makeReportMapSwitch({ ...w.deps, logger });
    await report({ vehicleId: 'A', message: { state: 'NOPE', mapId: 'm' } });
    await report({ vehicleId: 'A', message: { state: 5 } });
    await report({ vehicleId: 'A', message: { state: 'FAILED' } });
    expect(w.logs).toEqual([]);
    expect(warns).toEqual([
      expect.objectContaining({ event: 'MAP_SWITCH_UNKNOWN', vehicleId: 'A', detail: { mapId: 'm', state: 'NOPE' } }),
      expect.objectContaining({ event: 'MAP_SWITCH_UNKNOWN', vehicleId: 'A', detail: { mapId: null, state: null } }),
      expect.objectContaining({ event: 'MAP_SWITCH_FROM_UNKNOWN_VEHICLE', vehicleId: 'A', detail: { mapId: null, state: 'FAILED' } }),
    ]);
    exists = true;
    await report({ vehicleId: 'A', message: { state: 'FAILED', mapId: 'm', reason: '' } });
    expect(w.logs).toEqual([{ kind: 'MAP_SWITCH', level: 'ERROR', state: 'FAILED', mapId: 'm', reason: null, details: { kind: 'MAP', state: 'FAILED', mapId: 'm', reason: '' } }]);
  });
});

describe('車両の管理（manageVehicles）', () => {
  test('登録：ID → 表示名 → 重複の順に確かめ、通信断で作って知らせる', async () => {
    const w = world();
    let exists = true;
    const created: unknown[] = [];
    w.vehicles.exists = async () => exists;
    w.vehicles.create = async (v) => (created.push(v), record({ id: v.id, status: v.status }));
    const m = makeManageVehicles(w.deps);
    expect(await m.register({ id: 'x', name: '' })).toEqual({ kind: 'refused', reason: 'INVALID_ID' });
    expect(await m.register({ id: 'agv-01', name: '' })).toEqual({ kind: 'refused', reason: 'INVALID_NAME' });
    expect(await m.register({ id: 'agv-01', name: 'x' })).toEqual({ kind: 'refused', reason: 'ALREADY_EXISTS' });
    exists = false;
    expect((await m.register({ id: 'agv-01', name: 'x', cameraUrl: 'http://c' })).kind).toBe('done');
    expect(created).toEqual([{ id: 'AGV-01', status: 'OFFLINE', name: 'x', cameraUrl: 'http://c', camera2Url: undefined }]);
    expect(w.events).toEqual([{ type: 'VehiclesChanged' }]);
  });

  test('削除：車両をロックしてから受け持ちのタスクを数える', async () => {
    const w = world();
    const m = makeManageVehicles(w.deps);
    expect(await m.remove('A')).toEqual({ kind: 'done' });
    expect(w.trace).toEqual(['tx', 'lock', 'delete', 'event:VehiclesChanged']);
  });

  test('テスト用の切り替え：読んだ状態のときだけ書き、変わっていたら読み直す。5回で諦める', async () => {
    const w = world();
    let status: VehicleStatus = 'OFFLINE';
    let failures = 2;
    const writes: unknown[] = [];
    w.vehicles.findById = async () => record({ status });
    w.vehicles.changeStatusIf = async (_id, from, change) => {
      writes.push({ from, ...change });
      if (failures-- > 0) return null;
      status = change.status;
      return record({ status });
    };
    const m = makeManageVehicles(w.deps);
    expect(await m.setTestOnline('A', true, '花子')).toMatchObject({ kind: 'done', vehicle: { status: 'IDLE' } });
    expect(writes).toHaveLength(3);
    expect(writes[0]).toEqual({ from: 'OFFLINE', status: 'IDLE', lastHeartbeat: NOW });
    expect(w.testOnline.has('A')).toBe(true);
    expect(w.logs).toEqual([{ kind: 'TEST_ONLINE', online: true, actorName: '花子' }]);

    w.vehicles.changeStatusIf = async () => null;
    await expect(m.setTestOnline('A', false, '花子')).rejects.toThrow();

    status = 'ERROR';
    expect(await m.setTestOnline('A', false, '花子')).toEqual({ kind: 'refused', reason: 'IN_EMERGENCY' });
    w.vehicles.findById = async () => null;
    expect(await m.setTestOnline('A', false, '花子')).toEqual({ kind: 'refused', reason: 'VEHICLE_NOT_FOUND' });
  });
});
