import { describe, expect, test } from 'vitest';
import {
  EMERGENCY_LOOKBACK_MS,
  RECOVERABLE_EMERGENCY_CODES,
  addEmergencyCause,
  allowsRecoveryActions,
  canReleaseEmergency,
  causesAfterRecovered,
  causesAfterRelease,
  decideRelease,
  emergencyCodeOf,
  hasLatchedCause,
  isRecoverableEmergencyCode,
  restoreEmergencyCauses,
  shouldHoldOnRelease,
} from './emergency.js';

const set = (...codes: string[]) => new Set(codes);
const at = (s: number) => new Date(Date.UTC(2026, 11, 1, 0, 0, s));

describe('原因の分類', () => {
  test('SAFETY-020 自動で戻る原因は8つ。Web からの緊急停止と、原因が分からない異常（一覧に無い原因も）は解除が要る', () => {
    expect([...RECOVERABLE_EMERGENCY_CODES].sort()).toEqual(
      ['BLOCKED', 'COMM_LOST', 'ESP32_LOST', 'IMU_FAIL', 'LIDAR_FAIL', 'LOCALIZATION_LOST', 'PCA_FAIL', 'US_STOP'],
    );
    expect(isRecoverableEmergencyCode('LIDAR_FAIL')).toBe(true);
    expect(isRecoverableEmergencyCode('WEB_ESTOP')).toBe(false);
    expect(isRecoverableEmergencyCode('UNKNOWN')).toBe(false);
    expect(isRecoverableEmergencyCode('ESTOP_BUTTON')).toBe(false);
  });

  test('原因の無い知らせは原因不明', () => {
    expect(emergencyCodeOf('BLOCKED')).toBe('BLOCKED');
    expect(emergencyCodeOf('')).toBe('UNKNOWN');
    expect(emergencyCodeOf(undefined)).toBe('UNKNOWN');
    expect(emergencyCodeOf(3)).toBe('UNKNOWN');
  });

  test('記録をさかのぼるのは10分', () => {
    expect(EMERGENCY_LOOKBACK_MS).toBe(600000);
  });
});

describe('ラッチ', () => {
  test('原因を足す（元の集合は変えない）', () => {
    const before = set('BLOCKED');
    const after = addEmergencyCause(before, null);
    expect([...after]).toEqual(['BLOCKED', 'UNKNOWN']);
    expect([...before]).toEqual(['BLOCKED']);
    expect([...addEmergencyCause(undefined, 'US_STOP')]).toEqual(['US_STOP']);
  });

  test('解除が必要な原因が1つでもあればラッチ', () => {
    expect(hasLatchedCause(undefined)).toBe(false);
    expect(hasLatchedCause(set())).toBe(false);
    expect(hasLatchedCause(set('BLOCKED', 'COMM_LOST'))).toBe(false);
    expect(hasLatchedCause(set('BLOCKED', 'WEB_ESTOP'))).toBe(true);
    expect(hasLatchedCause(set('UNKNOWN'))).toBe(true);
  });

  test('立て直しの操作を許すのは、原因が1つ以上あり、すべて自動で戻るときだけ', () => {
    expect(allowsRecoveryActions(null)).toBe(false);
    expect(allowsRecoveryActions(undefined)).toBe(false);
    expect(allowsRecoveryActions(set())).toBe(false);
    expect(allowsRecoveryActions(set('LOCALIZATION_LOST'))).toBe(true);
    expect(allowsRecoveryActions(set('LOCALIZATION_LOST', 'ESTOP_BUTTON'))).toBe(false);
  });

  test('FLEET-003・009 車両が異常以外を知らせたら、自動で戻る原因だけ忘れ、ラッチする原因は残す', () => {
    expect(causesAfterRecovered(set('LOCALIZATION_LOST', 'LIDAR_FAIL'))).toBeNull();
    expect([...causesAfterRecovered(set('BLOCKED', 'WEB_ESTOP', 'UNKNOWN'))!]).toEqual(['WEB_ESTOP', 'UNKNOWN']);
    expect(causesAfterRecovered(undefined)).toBeNull();
  });

  test('解除で忘れるのはラッチする原因だけ', () => {
    expect([...causesAfterRelease(set('LOCALIZATION_LOST', 'ESTOP_BUTTON', 'UNKNOWN'))]).toEqual(['LOCALIZATION_LOST']);
    expect(causesAfterRelease(set('WEB_ESTOP')).size).toBe(0);
  });
});

describe('記録からの読み直し', () => {
  test('記録が無ければ分からない（null）', () => {
    expect(restoreEmergencyCauses([], null)).toBeNull();
  });

  test('最後の解除より前のラッチする原因は解除済み。自動で戻る原因は前後にかかわらず数える', () => {
    const records = [
      { code: 'ESTOP_BUTTON', at: at(1) },
      { code: 'BLOCKED', at: at(1) },
      { code: 'US_STOP', at: at(5) },
    ];
    expect([...restoreEmergencyCauses(records, at(2))!].sort()).toEqual(['BLOCKED', 'US_STOP']);
  });

  test('解除より後のラッチする原因は残る。解除ちょうどの時刻は解除済みにしない', () => {
    expect([...restoreEmergencyCauses([{ code: 'ESTOP_BUTTON', at: at(2) }], at(2))!]).toEqual(['ESTOP_BUTTON']);
    expect([...restoreEmergencyCauses([{ code: 'ESTOP_BUTTON', at: at(3) }], at(2))!]).toEqual(['ESTOP_BUTTON']);
  });

  test('解除の記録が無ければ、全部残る。code の無い記録は原因不明', () => {
    expect([...restoreEmergencyCauses([{ code: undefined, at: at(1) }, { code: 'BLOCKED', at: at(1) }], null)!]).toEqual(['UNKNOWN', 'BLOCKED']);
  });

  test('解除済みのものしか無ければ null', () => {
    expect(restoreEmergencyCauses([{ code: 'ESTOP_BUTTON', at: at(1) }], at(2))).toBeNull();
  });
});

describe('解除', () => {
  test('閲覧者は解除できない', () => {
    expect(canReleaseEmergency('VIEWER')).toBe(false);
    expect(canReleaseEmergency('OPERATOR')).toBe(true);
    expect(canReleaseEmergency('ADMIN')).toBe(true);
  });

  test('異常停止中の車両だけ解除できる', () => {
    expect(decideRelease(null)).toBe('VEHICLE_NOT_FOUND');
    expect(decideRelease('IDLE')).toBe('NOT_IN_EMERGENCY');
    expect(decideRelease('OFFLINE')).toBe('NOT_IN_EMERGENCY');
    expect(decideRelease('ERROR')).toBeNull();
  });

  test('やりかけの移動がある・分からないときは一時停止のままにする', () => {
    expect(shouldHoldOnRelease(true)).toBe(true);
    expect(shouldHoldOnRelease(null)).toBe(true);
    expect(shouldHoldOnRelease(false)).toBe(false);
  });
});
