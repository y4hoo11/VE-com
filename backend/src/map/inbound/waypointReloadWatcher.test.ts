// 起動のときに読めなかった DB の地点を、読めるまで読み直す見回り（MAP-103）
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { RELOAD_INTERVAL_MS, WaypointReloadWatcher } from './waypointReloadWatcher';

function fakeEditing(failures: number) {
  let loaded = false;
  const calls = { load: 0, publishAll: 0 };
  return {
    calls,
    editing: {
      load: async () => {
        calls.load++;
        if (calls.load <= failures) throw new Error('DB につながらない');
        loaded = true;
      },
      isLoaded: () => loaded,
      publishAll: () => {
        calls.publishAll++;
      },
    },
  };
}

describe('WaypointReloadWatcher', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  test('読めるまで 5 秒ごとに読み直し、読めたら全車両に送ってやめる', async () => {
    const { editing, calls } = fakeEditing(2);
    const watcher = new WaypointReloadWatcher(editing);
    watcher.start();
    await vi.advanceTimersByTimeAsync(RELOAD_INTERVAL_MS * 2);
    expect(calls).toEqual({ load: 2, publishAll: 0 });
    await vi.advanceTimersByTimeAsync(RELOAD_INTERVAL_MS);
    expect(calls).toEqual({ load: 3, publishAll: 1 });
    await vi.advanceTimersByTimeAsync(RELOAD_INTERVAL_MS * 3);
    expect(calls).toEqual({ load: 3, publishAll: 1 });
  });

  test('管理者が地点を見たときに先に読めていたら、読み直さずに全車両に送ってやめる（MAP-104）', async () => {
    const { editing, calls } = fakeEditing(0);
    await editing.load();
    const watcher = new WaypointReloadWatcher(editing);
    watcher.start();
    await vi.advanceTimersByTimeAsync(RELOAD_INTERVAL_MS * 3);
    expect(calls).toEqual({ load: 1, publishAll: 1 });
  });
});
