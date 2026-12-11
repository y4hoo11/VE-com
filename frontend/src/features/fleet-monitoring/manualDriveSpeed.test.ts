import { describe, expect, test } from 'vitest';
import { DRIVE_SEND_MS, LINEAR_DEFAULT, LINEAR_MAX, LINEAR_MIN, TURN_DEFAULT, TURN_SPEEDS, clampLinear, driveVelocity, type DriveKey } from './manualDriveSpeed';

const keys = (...k: DriveKey[]) => new Set<DriveKey>(k);

describe('REMOTE-031: 前後の速さ（0.08〜0.34 m/s・0.01 刻み、選ばなければ 0.08）と曲がる速さ（3段階、選ばなければ 0.8）を別々に選ばせ、動かす操作の速さを送る', () => {
  test('選べる幅と、選ばなかったときの速さ', () => {
    expect([LINEAR_MIN, LINEAR_MAX, LINEAR_DEFAULT]).toEqual([0.08, 0.34, 0.08]);
    expect(TURN_SPEEDS.map((t) => t.angular)).toEqual([0.5, 0.8, 1.0]);
    expect(TURN_SPEEDS[TURN_DEFAULT].angular).toBe(0.8);
  });

  test('動かす操作を続けている間は、0.2 秒ごとに送る', () => {
    expect(DRIVE_SEND_MS).toBe(200);
  });

  test('選んでいなければ、0.08 m/s・0.8 rad/s で前へ進みながら左へ曲がる', () => {
    expect(driveVelocity(keys('W', 'A'), LINEAR_DEFAULT, TURN_SPEEDS[TURN_DEFAULT].angular)).toEqual({ linear: 0.08, angular: 0.8 });
  });

  test.each([
    { 速さ: 0.08, 曲がる: 0.8, 押す: keys('W'), 前後: 0.08, 回転: 0 },
    { 速さ: 0.27, 曲がる: 0.5, 押す: keys('W', 'A'), 前後: 0.27, 回転: 0.5 },
    { 速さ: 0.34, 曲がる: 1.0, 押す: keys('S', 'D'), 前後: -0.34, 回転: -1.0 },
    { 速さ: 0.2, 曲がる: 0.5, 押す: keys('A'), 前後: 0, 回転: 0.5 },
    { 速さ: 0.2, 曲がる: 0.8, 押す: keys('W', 'S'), 前後: 0, 回転: 0 },
  ])('$速さ m/s・$曲がる rad/s で押したら、前へ $前後・回転 $回転 を送る', ({ 速さ, 曲がる, 押す, 前後, 回転 }) => {
    expect(driveVelocity(押す, 速さ, 曲がる)).toEqual({ linear: 前後, angular: 回転 });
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
