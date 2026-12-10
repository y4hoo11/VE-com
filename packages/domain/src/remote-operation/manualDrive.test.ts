import { describe, expect, test } from 'vitest';
import { IDLE_TIMEOUT_MS, MAX_ANGULAR, MAX_LINEAR, MOVE_TIMEOUT_MS, clampSpeed, decideDrive, decideDriveTimeout, occupiedBy, type DriveSession } from './manualDrive.js';

const session = (over: Partial<DriveSession> = {}): DriveSession => ({ vehicleId: 'A', userId: 'u1', username: '先の人', screenId: 's1', lastAt: 0, moving: false, ...over });

describe('速さ', () => {
  test('上限で切り、小数2桁に丸める', () => {
    expect([MAX_LINEAR, MAX_ANGULAR]).toEqual([0.3, 1]);
    expect(clampSpeed(1, MAX_LINEAR)).toBe(0.3);
    expect(clampSpeed(-5, MAX_ANGULAR)).toBe(-1);
    expect(clampSpeed(0.123, MAX_LINEAR)).toBe(0.12);
    expect(clampSpeed(0.456, MAX_ANGULAR)).toBe(0.46);
    expect(clampSpeed(-0.3, MAX_LINEAR)).toBe(-0.3);
  });
});

describe('占有', () => {
  test('ほかの画面が操縦中なら断る。同じ画面・だれもいないなら断らない', () => {
    expect(occupiedBy(session(), 's2')).toEqual({ code: 'OCCUPIED', by: '先の人' });
    expect(occupiedBy(session(), 's1')).toBeNull();
    expect(occupiedBy(undefined, 's1')).toBeNull();
  });
});

describe('操縦してよいか', () => {
  const facts = (over: Partial<{ status: string | null; recoverable: boolean; latched: boolean; tasks: number }> = {}) => {
    const calls: string[] = [];
    const f = { status: 'IDLE' as string | null, recoverable: false, latched: false, tasks: 0, ...over };
    return {
      calls,
      vehicle: async () => {
        calls.push('vehicle');
        return {
          status: f.status,
          recoverable: async () => (calls.push('recoverable'), f.recoverable),
          latched: () => f.latched,
          activeTasks: async () => (calls.push('tasks'), f.tasks),
        };
      },
    };
  };
  const input = (over: Partial<{ role: string; vehicleId: string; screenId: string; current: DriveSession | undefined }> = {}) => ({
    role: 'OPERATOR',
    vehicleId: 'A',
    screenId: 's1',
    current: undefined,
    ...over,
  });

  test('役割 → 車両ID → 占有の順。ここで断れば車両は読まない', async () => {
    const f = facts();
    expect(await decideDrive(input({ role: 'VIEWER', vehicleId: '' }), f.vehicle)).toEqual({ code: 'VIEWER_CANNOT_DRIVE' });
    expect(await decideDrive(input({ vehicleId: '' }), f.vehicle)).toEqual({ code: 'NO_VEHICLE_ID' });
    expect(await decideDrive(input({ current: session({ screenId: 's2', username: '他' }) }), f.vehicle)).toEqual({ code: 'OCCUPIED', by: '他' });
    expect(f.calls).toEqual([]);
  });

  test('車両の有無 → 通信断 → 異常停止中 → タスク', async () => {
    expect(await decideDrive(input(), facts({ status: null }).vehicle)).toEqual({ code: 'VEHICLE_NOT_FOUND' });
    expect(await decideDrive(input(), facts({ status: 'OFFLINE' }).vehicle)).toEqual({ code: 'VEHICLE_OFFLINE' });
    expect(await decideDrive(input(), facts({ status: 'ERROR' }).vehicle)).toEqual({ code: 'VEHICLE_IN_EMERGENCY' });
    expect(await decideDrive(input(), facts({ tasks: 1 }).vehicle)).toEqual({ code: 'VEHICLE_HAS_TASK' });
    expect(await decideDrive(input(), facts().vehicle)).toBeNull();
  });

  test('REMOTE-068 車両の知らせの前でも、解除待ちの緊急停止があれば操縦させない', async () => {
    expect(await decideDrive(input(), facts({ latched: true }).vehicle)).toEqual({ code: 'VEHICLE_IN_EMERGENCY' });
  });

  test('自動で戻る異常なら、異常停止中でも操縦できる', async () => {
    expect(await decideDrive(input(), facts({ status: 'ERROR', recoverable: true }).vehicle)).toBeNull();
  });

  test('異常停止中でなければ、安全には問い合わせない（覚えていない原因を記録から読み直さない）', async () => {
    const f = facts();
    await decideDrive(input(), f.vehicle);
    expect(f.calls).toEqual(['vehicle', 'tasks']);
  });
});

describe('タイムアウト', () => {
  test('動いている最中に 0.6 秒より長く届かなければ止める（操縦は続く）。ちょうどはまだ', () => {
    expect(MOVE_TIMEOUT_MS).toBe(600);
    expect(decideDriveTimeout({ moving: true, lastAt: 0 }, 600)).toBeNull();
    expect(decideDriveTimeout({ moving: true, lastAt: 0 }, 601)).toBe('STOP_MOVING');
    expect(decideDriveTimeout({ moving: false, lastAt: 0 }, 601)).toBeNull();
  });

  test('3分より長く何も操作が無ければ、操縦を終わりにする。ちょうどはまだ', () => {
    expect(IDLE_TIMEOUT_MS).toBe(180000);
    expect(decideDriveTimeout({ moving: false, lastAt: 0 }, 180000)).toBeNull();
    expect(decideDriveTimeout({ moving: false, lastAt: 0 }, 180001)).toBe('END_SESSION');
    // 動いたまま途切れたときは、まず止める
    expect(decideDriveTimeout({ moving: true, lastAt: 0 }, 180001)).toBe('STOP_MOVING');
  });
});
