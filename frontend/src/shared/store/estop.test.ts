// spec/safety/emergency-stop.feature の SAFETY-053・059 のうち、端末の側で知らせるところ。
// 運行管理システムが緊急停止の命令を送り、記録を残すところは、運行管理システムのシナリオのテスト
// （backend/test/scenarios/safety/emergency.test.ts の「Web からの緊急停止は、車両に EMERGENCY_STOP を送り〜」）が確かめる
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { socket, type SocketAck } from '../api/socket';
import { S, estop, stopAll } from './store';
import type { Vehicle } from './data';

let ack: ((res: SocketAck) => void) | undefined;

beforeEach(() => {
  vi.useFakeTimers();
  S.vehicles = [{ id: 'AGV-01', name: '1号機', online: true, status: 'RUNNING' } as Vehicle];
  (socket as { connected: boolean }).connected = true;
  vi.spyOn(socket, 'emit').mockImplementation(((_event: string, _data: unknown, cb: (res: SocketAck) => void) => {
    ack = cb;
    return socket;
  }) as typeof socket.emit);
});

afterEach(() => {
  vi.runOnlyPendingTimers();
  vi.useRealTimers();
  vi.restoreAllMocks();
  (socket as { connected: boolean }).connected = false;
  ack = undefined;
  S.vehicles = [];
  S.toasts = [];
});

const toasts = () => S.toasts.map((t) => t.msg);

test('SAFETY-053 端末と運行管理システムの間のつながりが切れていると、「1号機 の緊急停止: 運行管理システムとのリアルタイム接続が切れています」と知らせる', async () => {
  (socket as { connected: boolean }).connected = false;

  await estop('AGV-01');

  expect(socket.emit).not.toHaveBeenCalled();
  expect(toasts()).toEqual(['1号機 の緊急停止: 運行管理システムとのリアルタイム接続が切れています']);
});

test('SAFETY-053 緊急停止してから 5 秒たっても返事がないと、「1号機 の緊急停止: 運行管理システムから応答がありません」と知らせる', async () => {
  const done = estop('AGV-01');
  await vi.advanceTimersByTimeAsync(4999);
  expect(toasts()).toEqual([]);

  await vi.advanceTimersByTimeAsync(1);
  await done;

  expect(socket.emit).toHaveBeenCalledWith('manual_emergency_stop', { vehicleId: 'AGV-01' }, expect.any(Function));
  expect(toasts()).toEqual(['1号機 の緊急停止: 運行管理システムから応答がありません']);
});

test('SAFETY-059 7 秒たってから返事が来たら、「応答がありません」と知らせたあとに、「1号機 に緊急停止を送信しました」と知らせる', async () => {
  const done = estop('AGV-01');
  await vi.advanceTimersByTimeAsync(5000);
  await done;
  expect(toasts()).toEqual(['1号機 の緊急停止: 運行管理システムから応答がありません']);

  await vi.advanceTimersByTimeAsync(2000);
  ack?.({ ok: true });

  expect(toasts()).toEqual(['1号機 の緊急停止: 運行管理システムから応答がありません', '1号機 に緊急停止を送信しました']);
});

test('5 秒より前に返事が来たら、「送信しました」だけを知らせ、あとから「応答がありません」とは知らせない', async () => {
  const done = estop('AGV-01');
  await vi.advanceTimersByTimeAsync(1000);
  ack?.({ ok: true });
  await done;
  expect(toasts()).toEqual(['1号機 に緊急停止を送信しました']);

  // 知らせは 4 秒で消えるので、そのあとに何も出ないことを見る
  await vi.advanceTimersByTimeAsync(10000);
  expect(toasts()).toEqual([]);
});

// ---- 端末からの緊急停止・全車停止（SAFETY-010〜013・041・052） ----
// ここでは、端末が確認なしで命令を出すか、どの車両に出すか、何を知らせるかを確かめる。
// 運行管理システムが車両へ EMERGENCY_STOP を送る・記録を残す・解除待ちを覚えるところは、運行管理システムのシナリオのテスト
// （backend/test/scenarios/fleet-monitoring/vehicle-status.test.ts の FLEET-032）が確かめる。
// 運行管理システムは、1台ごとの命令を、その車両の宛先（agv/<車両ID>/command）にだけ送る

// 運行管理システムがすぐ受け付けたと返事をする
const answerOk = () =>
  vi.mocked(socket.emit).mockImplementation(((_event: string, _data: unknown, cb: (res: SocketAck) => void) => {
    cb({ ok: true });
    return socket;
  }) as typeof socket.emit);
const sent = () => vi.mocked(socket.emit).mock.calls.map(([event, data]) => [event, data]);
const estopTo = (vehicleId: string) => ['manual_emergency_stop', { vehicleId }];
const fleet = (...vs: [id: string, name: string, status: Vehicle['status']][]) =>
  vs.map(([id, name, status]) => ({ id, name, status, online: status !== 'OFFLINE' }) as Vehicle);

afterEach(() => {
  S.modal = null;
  S.user = { id: '', name: '', role: 'VIEWER' };
});

// 運行モニターの車両カードの「■ 停止」も、車両の詳細の「■ 1号機 を緊急停止」も、確認の小窓を開かずに estop を呼ぶ
test.each(['全車両の様子', 'AGV-01 の様子'])('SAFETY-010 %s を見ている人は、確認なしで AGV-01 を緊急停止でき、「1号機 に緊急停止を送信しました」と知らせる', async () => {
  S.user = { id: 'u-1', name: 'tanaka', role: 'OPERATOR' };
  answerOk();

  await estop('AGV-01');

  expect(S.modal).toBeNull();
  expect(sent()).toEqual([estopTo('AGV-01')]);
  expect(toasts()).toEqual(['1号機 に緊急停止を送信しました']);
});

test('SAFETY-011 全車停止は、確認なしで、異常停止中でない車両すべて（通信断の車両も含む）に緊急停止を送り、「全車停止を送信しました（2台）」と知らせる', async () => {
  S.user = { id: 'u-1', name: 'tanaka', role: 'OPERATOR' };
  S.vehicles = fleet(['AGV-01', '1号機', 'RUNNING'], ['AGV-02', '2号機', 'ERROR'], ['AGV-03', '3号機', 'OFFLINE']);
  answerOk();

  await stopAll();

  expect(S.modal).toBeNull();
  expect(sent()).toEqual([estopTo('AGV-01'), estopTo('AGV-03')]);
  expect(toasts()).toEqual(['全車停止を送信しました（2台）']);
});

test('SAFETY-052 止められる車両が1台もないときに全車停止すると、何も送らず、「止める対象の車両がありません」と知らせる', async () => {
  S.user = { id: 'u-1', name: 'tanaka', role: 'OPERATOR' };
  S.vehicles = fleet(['AGV-01', '1号機', 'ERROR'], ['AGV-02', '2号機', 'ERROR'], ['AGV-03', '3号機', 'ERROR']);

  await stopAll();

  expect(socket.emit).not.toHaveBeenCalled();
  expect(toasts()).toEqual(['止める対象の車両がありません']);
});

test('SAFETY-012 閲覧者も車両を緊急停止できる', async () => {
  S.user = { id: 'u-2', name: 'sato', role: 'VIEWER' };
  answerOk();

  await estop('AGV-01');

  expect(sent()).toEqual([estopTo('AGV-01')]);
  expect(toasts()).toEqual(['1号機 に緊急停止を送信しました']);
});

test('SAFETY-013 端末は、異常停止中の車両の緊急停止を受け付けず、何も送らず、何も知らせない', async () => {
  S.user = { id: 'u-1', name: 'tanaka', role: 'OPERATOR' };
  S.vehicles = fleet(['AGV-01', '1号機', 'ERROR']);

  await estop('AGV-01');

  expect(socket.emit).not.toHaveBeenCalled();
  expect(S.modal).toBeNull();
  expect(toasts()).toEqual([]);
});

test('SAFETY-041 全車停止は、全台への知らせではなく、1台ずつ緊急停止の命令を送り、「全車停止を送信しました（3台）」と知らせる', async () => {
  S.user = { id: 'u-1', name: 'tanaka', role: 'OPERATOR' };
  S.vehicles = fleet(['AGV-01', '1号機', 'RUNNING'], ['AGV-02', '2号機', 'RUNNING'], ['AGV-03', '3号機', 'IDLE']);
  answerOk();

  await stopAll();

  // 送るのは1台ごとの緊急停止だけ。全台へまとめて送るものは無い
  expect(sent()).toEqual([estopTo('AGV-01'), estopTo('AGV-02'), estopTo('AGV-03')]);
  expect(toasts()).toEqual(['全車停止を送信しました（3台）']);
});
