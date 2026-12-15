// 遠隔操作の言葉の表（wording.ts）の単体テスト。外から確かめにくいもの（3分待つ REMOTE-042）の記録の文を、ここで確かめる
import { describe, expect, test } from 'vitest';
import { driveRefusalText, remoteLogEntry } from './wording';

describe('手動操縦の文', () => {
  test('REMOTE-042 操作がなくて終えたときの記録の文', () => {
    expect(remoteLogEntry({ kind: 'DRIVE_ENDED', actorName: 'tanaka', reason: { code: 'IDLE_TIMEOUT' } })).toEqual({
      level: 'INFO',
      message: '手動操縦を終了しました（操作がなかった・操作: tanaka）',
    });
  });

  test('REMOTE-076 地点へ移動・ホームへ戻るの途中で断る文', () => {
    expect(driveRefusalText({ code: 'VEHICLE_MOVING' })).toBe('地点へ移動中は操縦できません');
  });
});
