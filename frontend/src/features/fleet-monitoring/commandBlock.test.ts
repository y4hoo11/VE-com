import { describe, expect, test } from 'vitest';
import { commandBlock, EMERGENCY_BLOCK, OFFLINE_BLOCK, POSE_MOVING_BLOCK, POSE_TASK_BLOCK, poseBlock } from './commandBlock';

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

describe('「現在地を設定する」のボタンは、自己位置を見失っていなくても押せる', () => {
  const idle = { online: true, status: 'IDLE', err: null, taskId: null, mode: 'IDLE', paused: false } as const;
  const err = (latched: boolean) => ({ code: 'LOCALIZATION_LOST', reason: '', latched, lost: true, source: 'agv', at: 0 });

  test('待機中なら押せる', () => {
    expect(poseBlock(idle)).toBeNull();
  });

  test('自然に戻る異常だけで異常停止中なら押せる', () => {
    expect(poseBlock({ ...idle, status: 'ERROR', err: err(false) })).toBeNull();
  });

  test('解除が要る原因が残っている・原因が分からない異常停止中なら押せない', () => {
    expect(poseBlock({ ...idle, status: 'ERROR', err: err(true) })).toBe(EMERGENCY_BLOCK);
    expect(poseBlock({ ...idle, status: 'ERROR', err: null })).toBe(EMERGENCY_BLOCK);
  });

  test('通信断・走っているタスクの途中・走っているタスクでない移動の途中なら押せない', () => {
    expect(poseBlock({ ...idle, online: false, status: 'OFFLINE' })).toBe(OFFLINE_BLOCK);
    expect(poseBlock({ ...idle, status: 'RUNNING', taskId: 't1', mode: 'TASK' })).toBe(POSE_TASK_BLOCK);
    expect(poseBlock({ ...idle, status: 'RUNNING', mode: 'GOTO' })).toBe(POSE_MOVING_BLOCK);
  });

  test('REMOTE-080 タスクの途中でも、一時停止中・自然に戻る異常だけで異常停止中なら押せる', () => {
    expect(poseBlock({ ...idle, status: 'RUNNING', taskId: 't1', mode: 'TASK', paused: true })).toBeNull();
    expect(poseBlock({ ...idle, status: 'ERROR', taskId: 't1', mode: 'TASK', err: err(false) })).toBeNull();
    expect(poseBlock({ ...idle, status: 'RUNNING', mode: 'GOTO', paused: true })).toBeNull();
  });
});
