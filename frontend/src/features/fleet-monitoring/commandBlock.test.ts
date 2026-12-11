import { describe, expect, test } from 'vitest';
import { commandBlock, EMERGENCY_BLOCK, OFFLINE_BLOCK } from './commandBlock';

describe('REMOTE-077: 異常停止中の車両にも、画面から一時停止を送れる', () => {
  test('異常停止中なら、一時停止のボタンは押せる', () => {
    expect(commandBlock({ online: true, status: 'ERROR' }, 'PAUSE')).toBeNull();
  });

  test('異常停止中なら、一時停止でない操作（再開など）のボタンは押せない', () => {
    expect(commandBlock({ online: true, status: 'ERROR' }, 'OTHER')).toBe(EMERGENCY_BLOCK);
  });
});

describe('REMOTE-003: 通信断の車両には、一時停止も送れない', () => {
  test.each(['PAUSE', 'OTHER'] as const)('%s のボタンは押せない', (command) => {
    expect(commandBlock({ online: false, status: 'OFFLINE' }, command)).toBe(OFFLINE_BLOCK);
  });

  test('つながっていて異常停止中でなければ、どのボタンも押せる', () => {
    expect(commandBlock({ online: true, status: 'RUNNING' }, 'PAUSE')).toBeNull();
    expect(commandBlock({ online: true, status: 'RUNNING' }, 'OTHER')).toBeNull();
  });
});
