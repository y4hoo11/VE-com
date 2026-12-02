import { describe, expect, test } from 'vitest';
import { MOVE_COMMANDS, decideVehicleCommand, readVehicleCommand, type VehicleCommand } from './vehicleCommand.js';

describe('命令を読む', () => {
  test('役割 → 車両ID → 種類の順に確かめる', () => {
    expect(readVehicleCommand('VIEWER', {})).toEqual({ refusal: 'VIEWER_CANNOT_OPERATE' });
    expect(readVehicleCommand('OPERATOR', null)).toEqual({ refusal: 'NO_VEHICLE_ID' });
    expect(readVehicleCommand('OPERATOR', { vehicleId: 3, type: 'PAUSE' })).toEqual({ refusal: 'NO_VEHICLE_ID' });
    expect(readVehicleCommand('OPERATOR', { vehicleId: 'A', type: 'JUMP' })).toEqual({ refusal: 'INVALID_COMMAND_TYPE' });
  });

  test('中身の無い命令', () => {
    for (const type of ['PAUSE', 'RESUME', 'CONFIRM', 'RETURN_HOME']) {
      expect(readVehicleCommand('ADMIN', { vehicleId: 'A', type, x: 1 })).toEqual({ vehicleId: 'A', command: { type } });
    }
  });

  test('地点へ移動：地点名（前後の空白を取る）が先、無ければ座標', () => {
    expect(readVehicleCommand('OPERATOR', { vehicleId: 'A', type: 'GOTO', target: ' Dock-B ', x: 1, y: 2 })).toEqual({ vehicleId: 'A', command: { type: 'GOTO', target: 'Dock-B' } });
    expect(readVehicleCommand('OPERATOR', { vehicleId: 'A', type: 'GOTO', target: ' ', x: 1, y: 2 })).toEqual({ vehicleId: 'A', command: { type: 'GOTO', x: 1, y: 2 } });
    expect(readVehicleCommand('OPERATOR', { vehicleId: 'A', type: 'GOTO', x: 1 })).toEqual({ refusal: 'NO_DESTINATION' });
    expect(readVehicleCommand('OPERATOR', { vehicleId: 'A', type: 'GOTO', x: 1, y: Infinity })).toEqual({ refusal: 'NO_DESTINATION' });
  });

  test('現在地の設定：x・y・向きが全部数のときだけ', () => {
    expect(readVehicleCommand('OPERATOR', { vehicleId: 'A', type: 'SET_POSE', x: 1, y: 2, theta: 0 })).toEqual({ vehicleId: 'A', command: { type: 'SET_POSE', x: 1, y: 2, theta: 0 } });
    expect(readVehicleCommand('OPERATOR', { vehicleId: 'A', type: 'SET_POSE', x: 1, y: 2 })).toEqual({ refusal: 'INVALID_POSE' });
    expect(readVehicleCommand('OPERATOR', { vehicleId: 'A', type: 'SET_POSE', x: '1', y: 2, theta: 0 })).toEqual({ refusal: 'INVALID_POSE' });
  });
});

describe('送ってよいか', () => {
  const facts = (over: Partial<{ status: string | null; recoverable: boolean; driving: boolean; tasks: number }> = {}) => {
    const f = { status: 'IDLE' as string | null, recoverable: false, driving: false, tasks: 0, ...over };
    return { status: f.status, recoverable: async () => f.recoverable, isManualDriving: () => f.driving, activeTasks: async () => f.tasks };
  };
  const pause: VehicleCommand = { type: 'PAUSE' };
  const setPose: VehicleCommand = { type: 'SET_POSE', x: 0, y: 0, theta: 0 };

  test('移動の命令は3つ', () => {
    expect(MOVE_COMMANDS).toEqual(['GOTO', 'RETURN_HOME', 'SET_POSE']);
  });

  test('未登録・通信断・異常停止中には送らない', async () => {
    expect(await decideVehicleCommand(pause, facts({ status: null }))).toBe('VEHICLE_NOT_FOUND');
    expect(await decideVehicleCommand(pause, facts({ status: 'OFFLINE' }))).toBe('VEHICLE_OFFLINE');
    expect(await decideVehicleCommand(pause, facts({ status: 'ERROR', recoverable: true }))).toBe('VEHICLE_IN_EMERGENCY');
    expect(await decideVehicleCommand(setPose, facts({ status: 'ERROR' }))).toBe('VEHICLE_IN_EMERGENCY');
  });

  test('自動で戻る異常なら、現在地の設定だけは送れる', async () => {
    expect(await decideVehicleCommand(setPose, facts({ status: 'ERROR', recoverable: true }))).toBeNull();
  });

  test('移動の命令は、手動操縦中・タスクを実行中には送らない。ほかの命令は送れる', async () => {
    expect(await decideVehicleCommand({ type: 'RETURN_HOME' }, facts({ driving: true }))).toBe('MANUAL_DRIVING');
    expect(await decideVehicleCommand({ type: 'GOTO', target: 'X' }, facts({ tasks: 1 }))).toBe('VEHICLE_HAS_TASK');
    expect(await decideVehicleCommand(pause, facts({ driving: true, tasks: 1 }))).toBeNull();
    expect(await decideVehicleCommand(setPose, facts())).toBeNull();
  });
});
