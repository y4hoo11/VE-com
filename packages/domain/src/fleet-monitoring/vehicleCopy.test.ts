import { describe, expect, test } from 'vitest';
import {
  DISCONNECT_KEEPS_STATUSES,
  HEARTBEAT_WATCHED_STATUSES,
  OFFLINE_AFTER_MS,
  decideTestOnline,
  heartbeatDeadline,
  isHeartbeatStale,
  mapSwitchLogLevel,
  pendingMoveFromTelemetry,
  statusForNewVehicle,
  telemetryClearsEmergency,
  telemetryStatusUpdate,
} from './vehicleCopy.js';

describe('定期報告で写しを更新する', () => {
  test('FLEET-002 届いた状態をそのまま写す', () => {
    expect(telemetryStatusUpdate('IDLE', 'RUNNING')).toEqual({ next: 'RUNNING', backOnline: false, keptInEmergency: false });
    expect(telemetryStatusUpdate('RUNNING', 'CHARGING').next).toBe('CHARGING');
  });

  test('FLEET-003 自然に戻る異常だけの異常停止中に異常以外が届いたら、その状態にする', () => {
    expect(telemetryStatusUpdate('ERROR', 'RUNNING')).toEqual({ next: 'RUNNING', backOnline: false, keptInEmergency: false });
    expect(telemetryStatusUpdate('ERROR', 'RUNNING', false)).toEqual({ next: 'RUNNING', backOnline: false, keptInEmergency: false });
  });

  test('FLEET-009 解除の操作が要る異常を覚えていれば、異常以外が届いても異常停止中のままにする', () => {
    expect(telemetryStatusUpdate('ERROR', 'IDLE', true)).toEqual({ next: undefined, backOnline: false, keptInEmergency: true });
    // 異常停止中が届く・状態の無い報告は、今までどおり
    expect(telemetryStatusUpdate('ERROR', 'ERROR', true)).toEqual({ next: 'ERROR', backOnline: false, keptInEmergency: false });
    expect(telemetryStatusUpdate('ERROR', undefined, true)).toEqual({ next: undefined, backOnline: false, keptInEmergency: false });
    // まだ異常停止中になっていない（Web から緊急停止を送った直後）なら、届いた状態を写す
    expect(telemetryStatusUpdate('RUNNING', 'RUNNING', true)).toEqual({ next: 'RUNNING', backOnline: false, keptInEmergency: false });
  });

  test('FLEET-004 異常停止中が届いても、原因は消えない', () => {
    expect(telemetryStatusUpdate('RUNNING', 'ERROR')).toEqual({ next: 'ERROR', backOnline: false, keptInEmergency: false });
  });

  test('FLEET-005 通信断に状態の無い報告が届いても、通信断のままにし、戻ったとはしない', () => {
    expect(telemetryStatusUpdate('OFFLINE', undefined)).toEqual({ next: undefined, backOnline: false, keptInEmergency: false });
    expect(telemetryStatusUpdate('OFFLINE', 'FLYING')).toEqual({ next: undefined, backOnline: false, keptInEmergency: false });
  });

  test('FLEET-008 通信断に状態の入った報告が届いたら、その状態にして戻ったと記録する', () => {
    expect(telemetryStatusUpdate('OFFLINE', 'ERROR')).toEqual({ next: 'ERROR', backOnline: true, keptInEmergency: false });
    expect(telemetryStatusUpdate('OFFLINE', 'CHARGING')).toEqual({ next: 'CHARGING', backOnline: true, keptInEmergency: false });
  });

  test('通信断が届いても、戻ったとはしない', () => {
    expect(telemetryStatusUpdate('OFFLINE', 'OFFLINE')).toEqual({ next: 'OFFLINE', backOnline: false, keptInEmergency: false });
  });

  test('FLEET-006 通信断以外に状態の無い報告が届いても、変えない。知らない状態も無いものとして扱う', () => {
    expect(telemetryStatusUpdate('RUNNING', undefined)).toEqual({ next: undefined, backOnline: false, keptInEmergency: false });
    expect(telemetryStatusUpdate('RUNNING', 'FLYING')).toEqual({ next: undefined, backOnline: false, keptInEmergency: false });
    expect(telemetryStatusUpdate(null, undefined)).toEqual({ next: undefined, backOnline: false, keptInEmergency: false });
  });

  test('原因が消えたかは、届いた状態だけで決まる', () => {
    expect(telemetryClearsEmergency('IDLE')).toBe(true);
    expect(telemetryClearsEmergency('ERROR')).toBe(false);
    expect(telemetryClearsEmergency(undefined)).toBe(false);
    expect(telemetryClearsEmergency('idle')).toBe(false);
  });

  test('FLEET-001・007 未登録の車両は、届いた状態（無ければ待機中）で登録する', () => {
    expect(statusForNewVehicle('RUNNING')).toBe('RUNNING');
    expect(statusForNewVehicle(undefined)).toBe('IDLE');
    expect(statusForNewVehicle('')).toBe('IDLE');
    expect(statusForNewVehicle(0)).toBe('IDLE');
    // 文字でない値も確かめずにそのまま渡す（DB が断るので登録されない。前の shared/mqttService.ts と同じ）
    expect(statusForNewVehicle(5)).toBe(5);
  });
});

describe('やりかけの移動', () => {
  test('taskId・goal の無い報告（ラズパイ）からは分からない', () => {
    expect(pendingMoveFromTelemetry({ queued: 3 })).toBeUndefined();
  });

  test('taskId・goal・待ち行列のどれかがあれば、やりかけ', () => {
    expect(pendingMoveFromTelemetry({ taskId: 'T1' })).toBe(true);
    expect(pendingMoveFromTelemetry({ goal: 'Dock-A', taskId: null })).toBe(true);
    expect(pendingMoveFromTelemetry({ taskId: null, goal: null, queued: 1 })).toBe(true);
    expect(pendingMoveFromTelemetry({ taskId: null, goal: null, queued: 0 })).toBe(false);
    expect(pendingMoveFromTelemetry({ taskId: '', goal: '' })).toBe(false);
  });
});

describe('通信の途切れ', () => {
  const now = new Date(Date.UTC(2026, 11, 1, 0, 0, 10));

  test('FLEET-022 最後の定期報告から5秒より長くたったら途切れた。ちょうど5秒はまだ', () => {
    expect(OFFLINE_AFTER_MS).toBe(5000);
    expect(heartbeatDeadline(now).getTime()).toBe(now.getTime() - 5000);
    expect(isHeartbeatStale('IDLE', new Date(now.getTime() - 5000), now)).toBe(false);
    expect(isHeartbeatStale('IDLE', new Date(now.getTime() - 5001), now)).toBe(true);
    expect(isHeartbeatStale('RUNNING', null, now)).toBe(true);
    expect(isHeartbeatStale('CHARGING', new Date(now.getTime() - 9000), now)).toBe(true);
  });

  test('FLEET-021 異常停止中・通信断は見張らない', () => {
    expect(HEARTBEAT_WATCHED_STATUSES).toEqual(['IDLE', 'RUNNING', 'CHARGING']);
    expect(isHeartbeatStale('ERROR', null, now)).toBe(false);
    expect(isHeartbeatStale('OFFLINE', null, now)).toBe(false);
  });

  test('FLEET-020・125 接続が切れた知らせで変えないのは、通信断だけ（異常停止中も通信断にする）', () => {
    expect(DISCONNECT_KEEPS_STATUSES).toEqual(['OFFLINE']);
  });
});

describe('【仮】テスト用のオンライン切り替え', () => {
  test('異常停止中は切り替えない', () => {
    expect(decideTestOnline('ERROR', true)).toEqual({ refusal: 'IN_EMERGENCY' });
    expect(decideTestOnline('ERROR', false)).toEqual({ refusal: 'IN_EMERGENCY' });
  });

  test('オンラインにするとき、通信断なら待機中、ほかはそのまま。オフラインは通信断', () => {
    expect(decideTestOnline('OFFLINE', true)).toEqual({ next: 'IDLE' });
    expect(decideTestOnline('RUNNING', true)).toEqual({ next: 'RUNNING' });
    expect(decideTestOnline('IDLE', false)).toEqual({ next: 'OFFLINE' });
  });
});

describe('地図の切り替えの結果', () => {
  test('state ごとの重さ。知らないものは残さない', () => {
    expect(mapSwitchLogLevel('PENDING')).toBe('INFO');
    expect(mapSwitchLogLevel('CHANGED')).toBe('INFO');
    expect(mapSwitchLogLevel('LOCKED')).toBe('WARN');
    expect(mapSwitchLogLevel('FAILED')).toBe('ERROR');
    expect(mapSwitchLogLevel('UNKNOWN')).toBeNull();
    expect(mapSwitchLogLevel('constructor')).toBeNull();
    expect(mapSwitchLogLevel(undefined)).toBeNull();
  });
});
