// 遠隔操作の application の単体テスト（ポートと時計を偽物に差し替える）。
// 時間が条件のもの（動いている最中に 0.6 秒途切れたら止める・3分操作が無ければ終わり）は、外からは確かめていないので、ここで確かめる
import { describe, expect, test, vi } from 'vitest';
import type { DriveSession, VehicleStatus } from '@ve-con/domain';
import { makeManualDrive, type Driver } from './manualDrive';
import { makeSendVehicleCommand } from './sendVehicleCommand';
import type { RemoteOperationEvent } from './events';
import type { RemoteLogEvent } from './ports';
import { presentCommandResult } from '../inbound/presenters';
import { remoteLogEntry } from '../wording';

function world(opts: { status?: VehicleStatus | null; tasks?: number; recoverable?: boolean; connected?: boolean; pendingMove?: boolean | null } = {}) {
  let now = 1_000_000;
  const sent: [string, number, number][] = [];
  const commands: unknown[] = [];
  const logs: RemoteLogEvent[] = [];
  const events: RemoteOperationEvent[] = [];
  const sessions = new Map<string, DriveSession>();
  const state = {
    status: (opts.status === undefined ? 'IDLE' : opts.status) as VehicleStatus | null,
    tasks: opts.tasks ?? 0,
    recoverable: opts.recoverable ?? false,
    pendingMove: (opts.pendingMove ?? null) as boolean | null,
  };
  const deps = {
    sessions: { get: (id: string) => sessions.get(id), set: (s: DriveSession) => void sessions.set(s.vehicleId, s), delete: (id: string) => void sessions.delete(id), all: () => [...sessions.values()] },
    vehicles: { findStatus: async () => state.status, countActiveTasks: async () => state.tasks },
    emergency: { allowsRecovery: async () => state.recoverable, hasLatched: () => false },
    moves: { pendingMove: () => state.pendingMove },
    map: { activeMapId: async () => 'demo_map', hasWaypoint: (_m: string, name: string) => name !== 'Dock-Z' },
    commands: {
      isConnected: () => opts.connected ?? true,
      manualDrive: (id: string, l: number, a: number) => void sent.push([id, l, a]),
      send: (_id: string, c: unknown) => void commands.push(c),
    },
    vehicleLog: { record: async (_id: string, e: RemoteLogEvent) => void logs.push(e) },
    events: { publish: (list: readonly RemoteOperationEvent[]) => void events.push(...list) },
    clock: { now: () => new Date(now) },
  };
  return { deps, sent, commands, logs, events, sessions, state, advance: (ms: number) => (now += ms) };
}

const driver = (over: Partial<Driver> = {}): Driver => ({ userId: 'u1', username: '太郎', role: 'OPERATOR', screenId: 's1', ...over });

describe('手動操縦（manualDrive）', () => {
  test('始める → 速さ → やめる。やめたら止めて記録し、操縦の終わりを知らせる', async () => {
    const w = world();
    const m = makeManualDrive(w.deps);
    expect(await m.begin(driver(), { vehicleId: 'A' })).toEqual({ ok: true });
    expect(m.isDriving('A')).toBe(true);
    expect(m.isUserDriving('u1')).toBe(true);
    expect(await m.drive(driver(), { vehicleId: 'A', linear: 1, angular: -2 })).toEqual({ ok: true });
    expect(m.finish('s2', { vehicleId: 'A' })).toEqual({ ok: true }); // ほかの画面の「やめる」は無視
    expect(m.isDriving('A')).toBe(true);
    m.finish('s1', { vehicleId: 'A' });
    expect(w.sent).toEqual([['A', 0.3, -1], ['A', 0, 0]]);
    expect(w.logs).toEqual([{ kind: 'DRIVE_STARTED', actorName: '太郎' }, { kind: 'DRIVE_ENDED', actorName: '太郎', reason: null }]);
    expect(w.events).toEqual([{ type: 'ManualDriveEnded', vehicleId: 'A' }]);
    expect(m.isUserDriving('u1')).toBe(false);
  });

  test('REMOTE-041 動いている最中に 600 ミリ秒より長く途切れたら、800 ミリ秒までに止まる指示を1回だけ送る（操縦は続き、記録は残さない）', async () => {
    const w = world();
    const m = makeManualDrive(w.deps);
    await m.drive(driver(), { vehicleId: 'A', linear: 0.2, angular: 0 });
    w.advance(600);
    m.checkTimeouts();
    expect(w.sent).toEqual([['A', 0.2, 0]]);
    w.advance(1);
    m.checkTimeouts();
    expect(w.sent).toEqual([['A', 0.2, 0], ['A', 0, 0]]);
    // 止めたあとは、もう止めない
    w.advance(1000);
    m.checkTimeouts();
    expect(w.sent).toHaveLength(2);
    expect(m.isDriving('A')).toBe(true);
    expect(w.logs).toEqual([{ kind: 'DRIVE_STARTED', actorName: '太郎' }]);
  });

  test('REMOTE-041 見回り（200 ミリ秒ごと。remote-operation/inbound/manualDriveWatcher.ts）が最も遅く回っても、最後の指示から 800 ミリ秒で止まる指示を送る', async () => {
    const w = world();
    const m = makeManualDrive(w.deps);
    await m.drive(driver(), { vehicleId: 'A', linear: 0.2, angular: 0 });
    // 見回りが、最後の指示とちょうど同じ時刻から 200 ミリ秒ごとに回る（600 ミリ秒ちょうどの回ではまだ止めない）
    for (let t = 200; t <= 600; t += 200) {
      w.advance(200);
      m.checkTimeouts();
    }
    expect(w.sent).toEqual([['A', 0.2, 0]]);
    w.advance(200); // 800 ミリ秒
    m.checkTimeouts();
    expect(w.sent).toEqual([['A', 0.2, 0], ['A', 0, 0]]);
  });

  test('REMOTE-042 180000 ミリ秒より長く何も操作が無ければ、180200 ミリ秒までに止めて、操縦を終えて記録し、操縦の終わりを知らせる（自動割り当てが走る）', async () => {
    const w = world();
    const m = makeManualDrive(w.deps);
    await m.begin(driver(), { vehicleId: 'A' });
    w.advance(180000);
    m.checkTimeouts();
    expect(m.isDriving('A')).toBe(true);
    w.advance(1);
    m.checkTimeouts();
    expect(m.isDriving('A')).toBe(false);
    expect(w.sent).toEqual([['A', 0, 0]]);
    expect(w.logs.at(-1)).toEqual({ kind: 'DRIVE_ENDED', actorName: '太郎', reason: { code: 'IDLE_TIMEOUT' } });
    expect(w.events).toEqual([{ type: 'ManualDriveEnded', vehicleId: 'A' }]);
  });

  test('REMOTE-042 見回り（200 ミリ秒ごと）が最も遅く回っても、始めてから 180200 ミリ秒で操縦を終える', async () => {
    const w = world();
    const m = makeManualDrive(w.deps);
    await m.begin(driver(), { vehicleId: 'A' });
    w.advance(180000); // 180000 ミリ秒ちょうどの回ではまだ終えない
    m.checkTimeouts();
    expect(m.isDriving('A')).toBe(true);
    w.advance(200);
    m.checkTimeouts();
    expect(m.isDriving('A')).toBe(false);
    expect(w.sent).toEqual([['A', 0, 0]]);
  });

  test.each([
    ['通信断', 'OFFLINE', { code: 'VEHICLE_OFFLINE' }],
    ['異常停止中', 'ERROR', { code: 'VEHICLE_IN_EMERGENCY' }],
  ] as const)('REMOTE-064 操縦の途中で車両が%sになったら、次の速さを待たずに止めて、操縦を終えて理由を記録し、操縦の終わりを知らせる', async (_label, status, refusal) => {
    const w = world();
    const m = makeManualDrive(w.deps);
    await m.begin(driver(), { vehicleId: 'A' });
    w.state.status = status;
    await m.vehicleChanged('A');
    expect(m.isDriving('A')).toBe(false);
    expect(w.sent).toEqual([['A', 0, 0]]);
    expect(w.logs.at(-1)).toEqual({ kind: 'DRIVE_ENDED', actorName: '太郎', reason: { code: 'REFUSED', refusal } });
    expect(w.events).toEqual([{ type: 'ManualDriveEnded', vehicleId: 'A' }]);
  });

  test('車両の状態が変わっても、自動で戻る異常・待機中なら操縦は続く。操縦していない車両には何もしない', async () => {
    const w = world();
    const m = makeManualDrive(w.deps);
    await m.vehicleChanged('A');
    await m.begin(driver(), { vehicleId: 'A' });
    w.state.status = 'ERROR';
    w.state.recoverable = true;
    await m.vehicleChanged('A');
    w.state.status = 'IDLE';
    await m.vehicleChanged('A');
    expect(m.isDriving('A')).toBe(true);
    expect(w.sent).toEqual([]);
    expect(w.events).toEqual([]);
  });

  test('車両の状態を読んでいる間に操縦をやめていたら、もう一度は終えない', async () => {
    const w = world();
    const m = makeManualDrive(w.deps);
    await m.begin(driver(), { vehicleId: 'A' });
    w.state.status = 'OFFLINE';
    const checking = m.vehicleChanged('A');
    m.finish('s1', { vehicleId: 'A' });
    await checking;
    expect(w.sent).toEqual([['A', 0, 0]]);
    expect(w.logs.filter((l) => l.kind === 'DRIVE_ENDED')).toEqual([{ kind: 'DRIVE_ENDED', actorName: '太郎', reason: null }]);
  });

  test('車両の状態を読んでいる間に、ほかの画面が操縦を始め直していたら、その操縦は終えない', async () => {
    const w = world();
    const m = makeManualDrive(w.deps);
    await m.begin(driver(), { vehicleId: 'A' });
    w.state.status = 'OFFLINE';
    const checking = m.vehicleChanged('A');
    m.finish('s1', { vehicleId: 'A' });
    w.state.status = 'IDLE';
    await m.begin(driver({ screenId: 's2' }), { vehicleId: 'A' });
    await checking;
    expect(m.isDriving('A')).toBe(true);
  });

  test('REMOTE-076 地点へ移動・ホームへ戻るの途中なら、操縦を始めさせず、何も送らず、記録もしない', async () => {
    const w = world({ pendingMove: true });
    const m = makeManualDrive(w.deps);
    expect(await m.begin(driver(), { vehicleId: 'A' })).toEqual({ ok: false, refusal: { code: 'VEHICLE_MOVING' } });
    expect(m.isDriving('A')).toBe(false);
    expect(w.sent).toEqual([]);
    expect(w.logs).toEqual([]);
  });

  test('止める指示（0）で、操作の時刻を新しくする', async () => {
    const w = world();
    const m = makeManualDrive(w.deps);
    await m.begin(driver(), { vehicleId: 'A' });
    w.advance(179000);
    await m.drive(driver(), { vehicleId: 'A', linear: 0, angular: 0 });
    w.advance(2000);
    m.checkTimeouts();
    expect(m.isDriving('A')).toBe(true);
  });

  test('REMOTE-063 操作がなくて操縦が終わったあとに、同じ画面から速さが届いたら、操縦をもう一度始めて記録し、速さを送る', async () => {
    const w = world();
    const m = makeManualDrive(w.deps);
    await m.begin(driver(), { vehicleId: 'A' });
    w.advance(180001);
    m.checkTimeouts();
    expect(m.isDriving('A')).toBe(false);

    expect(await m.drive(driver(), { vehicleId: 'A', linear: 0.2, angular: 0 })).toEqual({ ok: true });
    expect(m.isDriving('A')).toBe(true);
    expect(w.logs.at(-1)).toEqual({ kind: 'DRIVE_STARTED', actorName: '太郎' });
    expect(w.sent.at(-1)).toEqual(['A', 0.2, 0]);
  });

  test('止める指示（0）は、操縦していなくても、車両の状態にかかわらず送る', async () => {
    const w = world({ status: 'OFFLINE' });
    const m = makeManualDrive(w.deps);
    expect(await m.drive(driver(), { vehicleId: 'A', linear: 0, angular: 0 })).toEqual({ ok: true });
    expect(w.sent).toEqual([['A', 0, 0]]);
    expect(m.isDriving('A')).toBe(false);
  });

  test('操縦の途中で操縦できない状態になったら、速さを送らずに理由を付けて終わりにする', async () => {
    const w = world();
    const m = makeManualDrive(w.deps);
    await m.begin(driver(), { vehicleId: 'A' });
    w.state.tasks = 1;
    expect(await m.drive(driver(), { vehicleId: 'A', linear: 0.1, angular: 0 })).toEqual({ ok: false, refusal: { code: 'VEHICLE_HAS_TASK' } });
    expect(w.sent).toEqual([['A', 0, 0]]);
    expect(w.logs.at(-1)).toEqual({ kind: 'DRIVE_ENDED', actorName: '太郎', reason: { code: 'REFUSED', refusal: { code: 'VEHICLE_HAS_TASK' } } });
  });

  test('緊急停止・画面の切断で終わらせる。その画面の操縦だけ', async () => {
    const w = world();
    const m = makeManualDrive(w.deps);
    await m.begin(driver(), { vehicleId: 'A' });
    await m.begin(driver({ screenId: 's2', userId: 'u2', username: '花子' }), { vehicleId: 'B' });
    m.stopByScreen('s2');
    expect([m.isDriving('A'), m.isDriving('B')]).toEqual([true, false]);
    m.stopForEmergency('B'); // もう操縦していない車両は何もしない
    m.stopForEmergency('A');
    expect(m.isDriving('A')).toBe(false);
    expect(w.logs.filter((l) => l.kind === 'DRIVE_ENDED').map((l) => (l as { reason: unknown }).reason)).toEqual([{ code: 'SCREEN_DISCONNECTED' }, { code: 'EMERGENCY_STOP' }]);
    expect(w.events).toHaveLength(2);
  });

  test.each([
    ['緊急停止', (m: ReturnType<typeof makeManualDrive>) => m.stopForEmergency('A')],
    ['画面の切断', (m: ReturnType<typeof makeManualDrive>) => m.stopByScreen('s1')],
  ])('「始める」を経ずに速さが届き、始めた記録を書いている間に%sで終わったら、操縦は生き返らず、速さも送らない', async (_, stop) => {
    const w = world();
    let releaseLog!: () => void;
    const logWritten = new Promise<void>((r) => (releaseLog = r));
    w.deps.vehicleLog.record = async (_id: string, e: RemoteLogEvent) => {
      w.logs.push(e);
      if (e.kind === 'DRIVE_STARTED') await logWritten;
    };
    const m = makeManualDrive(w.deps);
    const driving = m.drive(driver(), { vehicleId: 'A', linear: 0.2, angular: 0 });
    await vi.waitFor(() => expect(w.logs).toHaveLength(1)); // 始めた記録を書いている途中
    expect(m.isDriving('A')).toBe(true);
    stop(m);
    releaseLog();
    expect(await driving).toEqual({ ok: true });
    expect(m.isDriving('A')).toBe(false);
    expect(m.isUserDriving('u1')).toBe(false);
    expect(w.sent).toEqual([['A', 0, 0]]); // 終わらせたときの止める指示だけ
    // 見回りでも何も送らない
    w.advance(1000);
    m.checkTimeouts();
    expect(w.sent).toEqual([['A', 0, 0]]);
  });

  test('ほかの画面が操縦中なら断る。速さの形が違えば断る。つながっていなければそう返す', async () => {
    const w = world({ connected: false });
    const m = makeManualDrive(w.deps);
    await m.begin(driver(), { vehicleId: 'A' });
    expect(await m.begin(driver({ screenId: 's2' }), { vehicleId: 'A' })).toEqual({ ok: false, refusal: { code: 'OCCUPIED', by: '太郎' } });
    expect(await m.drive(driver({ screenId: 's2' }), { vehicleId: 'A', linear: 0, angular: 0 })).toEqual({ ok: false, refusal: { code: 'OCCUPIED', by: '太郎' } });
    expect(await m.drive(driver(), { vehicleId: 'A', linear: 'x', angular: 0 })).toEqual({ ok: false, refusal: { code: 'INVALID_SPEED' } });
    expect(await m.drive(driver(), { linear: 0, angular: 0 })).toEqual({ ok: false, refusal: { code: 'NO_VEHICLE_ID' } });
    expect(await m.drive(driver(), { vehicleId: 'A', linear: 0.1, angular: 0 })).toEqual({ ok: false, notDelivered: true });
    expect(w.sent).toEqual([['A', 0.1, 0]]);
  });
});

describe('単発の命令（sendVehicleCommand）', () => {
  // 運行管理システムとブローカーの接続だけを切る手段は、シナリオのテストに無いので、ここで確かめる
  test('REMOTE-007 車両との通信網につながっていなくても、記録に残して送り、届いていないと返す', async () => {
    const w = world({ connected: false });
    const send = makeSendVehicleCommand({ ...w.deps, isManualDriving: () => false, isPaused: () => false });
    const result = await send({ role: 'OPERATOR', actorName: 'tanaka', data: { vehicleId: 'AGV-01', type: 'PAUSE' } });
    expect(result).toEqual({ ok: false, notDelivered: true });
    expect(presentCommandResult(result)).toEqual({ ok: false, error: '車両との通信網につながっていないため、命令がまだ車両に届いていません' });
    expect(w.logs).toEqual([{ kind: 'COMMAND_SENT', command: { type: 'PAUSE' }, actorName: 'tanaka' }]);
    expect(remoteLogEntry(w.logs[0]!)).toEqual({ level: 'INFO', message: '一時停止を指示しました（操作: tanaka）' });
    expect(w.commands).toEqual([{ type: 'PAUSE' }]);
  });

  test('REMOTE-053 先に記録してから送る。記録できなければ送らない', async () => {
    const w = world();
    const order: string[] = [];
    w.deps.vehicleLog.record = async (_id: string, e: RemoteLogEvent) => void order.push(`記録:${e.kind}`);
    w.deps.commands.send = (_id: string, c: unknown) => void order.push(`送る:${JSON.stringify(c)}`);
    const send = makeSendVehicleCommand({ ...w.deps, isManualDriving: () => false, isPaused: () => false });
    expect(await send({ role: 'OPERATOR', actorName: 'tanaka', data: { vehicleId: 'AGV-01', type: 'RETURN_HOME' } })).toEqual({ ok: true });
    expect(order).toEqual(['記録:COMMAND_SENT', '送る:{"type":"RETURN_HOME"}']);

    // 記録を保存できない（保存先が応答しない）なら、何も送らずに失敗する（画面には「命令を送れませんでした」と返す：socketHandlers.ts）
    const failing = world();
    failing.deps.vehicleLog.record = async () => {
      throw new Error('保存先が応答しない');
    };
    const sendFailing = makeSendVehicleCommand({ ...failing.deps, isManualDriving: () => false, isPaused: () => false });
    await expect(sendFailing({ role: 'OPERATOR', actorName: 'tanaka', data: { vehicleId: 'AGV-01', type: 'RETURN_HOME' } })).rejects.toThrow('保存先が応答しない');
    expect(failing.commands).toEqual([]);
  });

  test('断ったら何も送らない', async () => {
    const w = world();
    const send = makeSendVehicleCommand({ ...w.deps, isManualDriving: () => true, isPaused: () => false });
    expect(await send({ role: 'OPERATOR', actorName: 'x', data: { vehicleId: 'A', type: 'RETURN_HOME' } })).toEqual({ ok: false, refusal: 'MANUAL_DRIVING' });
    expect(await send({ role: 'VIEWER', actorName: 'x', data: { vehicleId: 'A', type: 'PAUSE' } })).toEqual({ ok: false, refusal: 'VIEWER_CANNOT_OPERATE' });
    expect(w.commands).toEqual([]);
    expect(w.logs).toEqual([]);
  });

  test('自動で戻る異常なら、現在地の設定だけ送れる', async () => {
    const w = world({ status: 'ERROR', recoverable: true });
    const send = makeSendVehicleCommand({ ...w.deps, isManualDriving: () => false, isPaused: () => false });
    expect(await send({ role: 'OPERATOR', actorName: 'x', data: { vehicleId: 'A', type: 'SET_POSE', x: 1, y: 2, theta: 0 } })).toEqual({ ok: true });
    expect(await send({ role: 'OPERATOR', actorName: 'x', data: { vehicleId: 'A', type: 'RESUME' } })).toEqual({ ok: false, refusal: 'VEHICLE_IN_EMERGENCY' });
  });
});
