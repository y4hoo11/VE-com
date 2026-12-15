// 遠隔操作の命令への返事（presenters.ts）の単体テスト。spec/remote-operation/manual-drive.feature のうち、運行管理システムが返す文と残す記録（REMOTE-062）。
// 画面がその文を示して操縦を終えることは、画面のテスト（frontend の VehicleDetail.test.tsx）が確かめる
import { expect, test } from 'vitest';
import type { DriveSession } from '@ve-con/domain';
import { makeManualDrive } from '../application/manualDrive';
import type { RemoteLogEvent } from '../application/ports';
import { remoteLogEntry } from '../wording';
import { presentDriveResult } from './presenters';

// 運行管理システムが車両との通信網から切れている（ほかのポートは、待機中の車両 AGV-01 が1台あるだけ）
function disconnected() {
  const sent: [string, number, number][] = [];
  const logs: RemoteLogEvent[] = [];
  const sessions = new Map<string, DriveSession>();
  const m = makeManualDrive({
    sessions: { get: (id) => sessions.get(id), set: (s) => void sessions.set(s.vehicleId, s), delete: (id) => void sessions.delete(id), all: () => [...sessions.values()] },
    vehicles: { findStatus: async () => 'IDLE', countActiveTasks: async () => 0 },
    emergency: { allowsRecovery: async () => false, hasLatched: () => false },
    commands: { isConnected: () => false, manualDrive: (id, l, a) => void sent.push([id, l, a]), send: () => {} },
    vehicleLog: { record: async (_id, e) => void logs.push(e) },
    events: { publish: () => {} },
    clock: { now: () => new Date(1_000_000) },
  });
  return { m, sent, logs };
}

const tanaka = { userId: 'u-1', username: 'tanaka', role: 'OPERATOR', screenId: 's-1' };

test('REMOTE-062 車両との通信網につながっていないときに速さの指示が届いたら、運行管理システムは届いていないと返し、端末が操縦を終えたら終了を記録する', async () => {
  const { m, logs } = disconnected();
  await m.begin(tanaka, { vehicleId: 'AGV-01' });

  // 前へ 0.2 m/s の速さの指示が届く → 応答は「届いていない」
  const ack = presentDriveResult(await m.drive(tanaka, { vehicleId: 'AGV-01', linear: 0.2, angular: 0 }));
  expect(ack).toEqual({ ok: false, error: '車両との通信網につながっていないため、操縦の命令が車両に届いていません' });
  // 画面が示す文（「手動操縦を止めました: 」＋応答の文）
  expect(`手動操縦を止めました: ${ack.error}`).toBe('手動操縦を止めました: 車両との通信網につながっていないため、操縦の命令が車両に届いていません');

  // 端末の側で操縦を終える（操縦をやめる知らせ）→ 手動操縦中でなくなり、終了を記録する
  expect(presentDriveResult(m.finish('s-1', { vehicleId: 'AGV-01' }))).toEqual({ ok: true });
  expect(m.isDriving('AGV-01')).toBe(false);
  expect(logs.map(remoteLogEntry)).toEqual([
    { level: 'INFO', message: '手動操縦を開始しました（操作: tanaka）' },
    { level: 'INFO', message: '手動操縦を終了しました（操作: tanaka）' },
  ]);
});
