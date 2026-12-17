import { describe, expect, test } from 'vitest';
import { commandBlock, EMERGENCY_BLOCK, OFFLINE_BLOCK, poseBlock, TASK_BLOCK } from './commandBlock';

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

describe('REMOTE-080: 端末の側で、現在地の設定は、自己位置を見失っていなくても、地点へ移動と同じ条件で送らせる', () => {
  const base = { online: true, status: 'IDLE' as const, err: null, taskId: null };
  const err = (latched: boolean) => ({ code: 'LOCALIZATION_LOST', reason: '', latched, lost: true, source: 'agv', at: 0 });

  test('待機中で、自己位置を見失っていなければ、送れる', () => {
    expect(poseBlock(base)).toBeNull();
  });

  test('タスクを持たずに動いている（地点へ移動の途中など）なら、送れる', () => {
    expect(poseBlock({ ...base, status: 'RUNNING' })).toBeNull();
  });

  test('通信断なら、送れない（REMOTE-003）', () => {
    expect(poseBlock({ ...base, online: false, status: 'OFFLINE' })).toBe(OFFLINE_BLOCK);
  });

  test('タスクを持っているなら、送れない（REMOTE-004）', () => {
    expect(poseBlock({ ...base, status: 'RUNNING', taskId: 't1' })).toBe(TASK_BLOCK);
  });

  test('自然に戻る異常だけで異常停止中なら、送れる（REMOTE-006）', () => {
    expect(poseBlock({ ...base, status: 'ERROR', err: err(false) })).toBeNull();
  });

  test('解除が要る原因・分からない原因があって異常停止中なら、送れない（REMOTE-054）', () => {
    expect(poseBlock({ ...base, status: 'ERROR', err: err(true) })).toBe(EMERGENCY_BLOCK);
    expect(poseBlock({ ...base, status: 'ERROR', err: null })).toBe(EMERGENCY_BLOCK);
  });
});
