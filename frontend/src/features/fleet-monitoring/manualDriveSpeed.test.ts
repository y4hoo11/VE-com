import { describe, expect, test } from 'vitest';
import { ANGULAR_MAX, ANGULAR_MIN, DRIVE_SEND_MS, LINEAR_DEFAULT, LINEAR_MAX, LINEAR_MIN, clampLinear, driveVelocity, turnSpeedFor, type DriveKey } from './manualDriveSpeed';

const keys = (...k: DriveKey[]) => new Set<DriveKey>(k);

describe('REMOTE-031: 前後の速さ（0.08〜0.34 m/s・0.01 刻み、選ばなければ 0.08）を選ばせ、曲がる速さ（0.5〜1.0 rad/s）は前後の速さから決めて、動かす操作の速さを送る', () => {
  test('選べる幅と、選ばなかったときの速さ', () => {
    expect([LINEAR_MIN, LINEAR_MAX, LINEAR_DEFAULT]).toEqual([0.08, 0.34, 0.08]);
    expect([ANGULAR_MIN, ANGULAR_MAX]).toEqual([0.5, 1.0]);
  });

  test.each([
    [0.08, 0.5],
    [0.15, 0.63],
    [0.21, 0.75],
    [0.34, 1.0],
  ])('前後の速さが %s m/s なら、曲がる速さは %s rad/s', (v, want) => {
    expect(turnSpeedFor(v)).toBe(want);
  });

  test('動かす操作を続けている間は、0.2 秒ごとに送る', () => {
    expect(DRIVE_SEND_MS).toBe(200);
  });

  test('選んでいなければ、0.08 m/s・0.5 rad/s で前へ進みながら左へ曲がる', () => {
    expect(driveVelocity(keys('W', 'A'), LINEAR_DEFAULT, turnSpeedFor(LINEAR_DEFAULT))).toEqual({ linear: 0.08, angular: 0.5 });
  });

  test.each([
    { 速さ: 0.08, 押す: keys('W'), 前後: 0.08, 回転: 0 },
    { 速さ: 0.21, 押す: keys('W', 'A'), 前後: 0.21, 回転: 0.75 },
    { 速さ: 0.34, 押す: keys('S', 'D'), 前後: -0.34, 回転: -1.0 },
    { 速さ: 0.15, 押す: keys('A'), 前後: 0, 回転: 0.63 },
    { 速さ: 0.2, 押す: keys('W', 'S'), 前後: 0, 回転: 0 },
  ])('$速さ m/s で押したら、前へ $前後・回転 $回転 を送る', ({ 速さ, 押す, 前後, 回転 }) => {
    expect(driveVelocity(押す, 速さ, turnSpeedFor(速さ))).toEqual({ linear: 前後, angular: 回転 });
  });
});

describe('REMOTE-071: 選べる幅の外の前後の速さは選ばせず、幅の端の速さにする', () => {
  test.each([
    [0.05, 0.08],
    [0.4, 0.34],
    [0.123, 0.12],
    [0.336, 0.34],
    [Number.NaN, 0.08],
  ])('%s m/s を選ぼうとしたら %s m/s になる', (v, want) => {
    expect(clampLinear(v)).toBe(want);
  });
});
