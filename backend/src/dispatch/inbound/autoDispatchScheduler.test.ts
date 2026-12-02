// dispatch/inbound/autoDispatchScheduler.test.ts（npm test -w backend）
// 自動割り当ての見回り。DISPATCH-020（3秒ごとの見回り）は時間が過ぎることが条件のシナリオなので、
// 本物の時計で外から確かめるシナリオのテスト（backend/test/scenarios）には、まだ書けない。
// ユースケース（runAutoDispatch）を偽物に差し替え、偽のタイマーで「見回りがいつユースケースを呼ぶか」を確かめる。
// 割り当ての決め方は packages/domain、ユースケースの分かれ道は dispatch/application/*.test.ts（docs/architecture.md の 16.1 の「時計」）
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { AutoDispatchScheduler } from './autoDispatchScheduler';
import type { AutoDispatchRun } from '../application/runAutoDispatch';
import type { DispatchEvent } from '../application/events';

const INTERVAL_MS = 3000;

const run = (over: Partial<AutoDispatchRun> = {}): AutoDispatchRun => ({ enabled: true, assigned: 0, waiting: new Map(), again: false, events: [], ...over });

let published: DispatchEvent[];
const make = (runImpl: () => Promise<AutoDispatchRun>) =>
  new AutoDispatchScheduler({
    run: vi.fn(runImpl),
    events: { publish: (list) => published.push(...list) },
    clock: { now: () => new Date() },
    intervalMs: INTERVAL_MS,
    onRequest: () => {},
  });

beforeEach(() => {
  published = [];
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

test('DISPATCH-020 きっかけが何も起きなくても、3秒ごとの見回りで割り当てる', async () => {
  const runs = vi.fn(async () => run());
  const scheduler = make(runs);
  scheduler.start();
  await vi.advanceTimersByTimeAsync(0);
  expect(runs).toHaveBeenCalledTimes(1); // 起動したとき

  await vi.advanceTimersByTimeAsync(INTERVAL_MS - 1);
  expect(runs).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(1);
  expect(runs).toHaveBeenCalledTimes(2); // ほかのきっかけは起こさずに、見回りで走る
  scheduler.stop();
});

test('走っている間に頼まれたら、終わってからもう1回だけ走る', async () => {
  let release!: () => void;
  const runs = vi
    .fn<() => Promise<AutoDispatchRun>>()
    .mockImplementationOnce(() => new Promise((r) => (release = () => r(run()))))
    .mockImplementation(async () => run());
  const scheduler = make(runs);
  scheduler.kick('1回目');
  scheduler.kick('2回目');
  scheduler.kick('3回目');
  expect(runs).toHaveBeenCalledTimes(1);
  release();
  await vi.advanceTimersByTimeAsync(0);
  expect(runs).toHaveBeenCalledTimes(2);
});

test('同時に起きた操作で決め直すときは、すぐにもう1回走る', async () => {
  const runs = vi
    .fn<() => Promise<AutoDispatchRun>>()
    .mockResolvedValueOnce(run({ again: true, waiting: new Map([['T1', { code: 'REPLANNING' }]]) }))
    .mockResolvedValue(run());
  const scheduler = make(runs);
  await scheduler.runNow();
  await vi.advanceTimersByTimeAsync(0);
  expect(runs).toHaveBeenCalledTimes(2);
});

test('割り当てていない理由が変わったときだけ、タスクの一覧が変わったと知らせる', async () => {
  const waiting = new Map([['T1', { code: 'NO_FREE_VEHICLE' as const }]]);
  const scheduler = make(async () => run({ waiting: new Map(waiting) }));
  await scheduler.runNow();
  expect(published).toEqual([{ type: 'TasksChanged' }]);
  expect(scheduler.noteFor('T1')).toEqual({ code: 'NO_FREE_VEHICLE' });
  await scheduler.runNow();
  expect(published).toEqual([{ type: 'TasksChanged' }]); // 同じ理由なので知らせない
});
