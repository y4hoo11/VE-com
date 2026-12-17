import { describe, expect, it } from 'vitest';
import { hasLatchedCause } from '@ve-con/domain';
import type { Log } from './data';
import { emergencyCauses } from './emergencyCauses';

const T = 1_000_000_000_000;
let id = 0;
// 記録は新しい順（画面の S.logs と同じ）に並べる
const log = (at: number, level: Log['level'], message: string, code?: string): Log => ({ id: ++id, at: T + at, vid: 'A', level, message, details: code ? { code } : undefined });
const estopByWeb = (at: number) => log(at, 'ERROR', 'Webから緊急停止を指示しました（操作: 作業者）');
const lost = (at: number) => log(at, 'ERROR', '緊急停止: 自己位置を見失った', 'LOCALIZATION_LOST');
const button = (at: number) => log(at, 'ERROR', '緊急停止: 非常停止スイッチ', 'ESTOP_BUTTON');
const released = (at: number) => log(at, 'INFO', '緊急状態を解除しました（操作: 作業者）');

describe('異常停止中の車両の原因を、画面の記録から集める', () => {
  it('Web から緊急停止したあとに見失ったら、解除の要る原因と見失いの両方を持つ', () => {
    const causes = emergencyCauses([lost(2000), estopByWeb(1000)], 'A', T + 3000, 'LOCALIZATION_LOST');
    expect(hasLatchedCause(causes)).toBe(true);
    expect(causes.has('LOCALIZATION_LOST')).toBe(true);
  });

  it('解除したあとは、解除済みの緊急停止を数えず、続いている見失いだけが残る', () => {
    const causes = emergencyCauses([released(3000), button(2000), lost(1000)], 'A', T + 4000);
    expect([...causes]).toEqual(['LOCALIZATION_LOST']);
    expect(hasLatchedCause(causes)).toBe(false);
  });

  it('記録より先に届いた知らせの原因も足す', () => {
    expect([...emergencyCauses([], 'A', T, 'LOCALIZATION_LOST')]).toEqual(['LOCALIZATION_LOST']);
  });

  it('ほかの車両の記録と、10分より古い記録は数えない', () => {
    const other = { ...estopByWeb(1000), vid: 'B' };
    const old = lost(-11 * 60 * 1000);
    expect(emergencyCauses([other, old], 'A', T + 2000).size).toBe(0);
  });
});
