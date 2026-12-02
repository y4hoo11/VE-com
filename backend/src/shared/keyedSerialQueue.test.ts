import { describe, expect, test, vi } from 'vitest';
import { KeyedSerialQueue, QueueTimeoutError } from './keyedSerialQueue';

const deferred = () => {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => (resolve = r));
  return { promise, resolve };
};

describe('KeyedSerialQueue', () => {
  test('同じキーは届いた順に1つずつ走る（前が終わるまで次は始まらない）', async () => {
    const q = new KeyedSerialQueue(() => {});
    const log: string[] = [];
    const first = deferred();
    const a = q.push('A', async () => {
      log.push('a1 start');
      await first.promise;
      log.push('a1 end');
    });
    const b = q.push('A', async () => {
      log.push('a2');
    });
    await Promise.resolve();
    await Promise.resolve();
    expect(log).toEqual(['a1 start']);
    first.resolve();
    await Promise.all([a, b]);
    expect(log).toEqual(['a1 start', 'a1 end', 'a2']);
  });

  test('ほかのキーは待たない', async () => {
    const q = new KeyedSerialQueue(() => {});
    const log: string[] = [];
    const block = deferred();
    const a = q.push('A', async () => {
      await block.promise;
      log.push('A');
    });
    await q.push('B', async () => {
      log.push('B');
    });
    expect(log).toEqual(['B']);
    block.resolve();
    await a;
    expect(log).toEqual(['B', 'A']);
  });

  test('失敗しても列は止まらず、失敗は onError に渡す。終わったキーは忘れる', async () => {
    const errors: unknown[] = [];
    const q = new KeyedSerialQueue((e) => errors.push(e));
    const log: string[] = [];
    void q.push('A', async () => {
      throw new Error('x');
    });
    await q.push('A', async () => {
      log.push('next');
    });
    expect(log).toEqual(['next']);
    expect(errors).toHaveLength(1);
    await Promise.resolve();
    expect(q.size).toBe(0);
  });

  test('latest：まだ始まっていない同じ種類の分は捨てて、最新の1件だけ残す。ほかの種類は捨てない。走っている分は止めない', async () => {
    const q = new KeyedSerialQueue(() => {});
    const log: string[] = [];
    const block = deferred();
    const first = q.push('A', async () => {
      await block.promise;
      log.push('t1');
    }, { tag: 'telemetry', latest: true });
    await Promise.resolve();
    const all = [
      first,
      q.push('A', async () => void log.push('t2'), { tag: 'telemetry', latest: true }),
      q.push('A', async () => void log.push('task'), { tag: 'task' }),
      q.push('A', async () => void log.push('t3'), { tag: 'telemetry', latest: true }),
      q.push('A', async () => void log.push('t4'), { tag: 'telemetry', latest: true }),
    ];
    expect(q.lengthOf('A')).toBe(3); // 走っている t1・task・t4
    block.resolve();
    await Promise.all(all);
    expect(log).toEqual(['t1', 'task', 't4']);
  });

  test('discard：まだ始まっていないその種類の分だけを捨てる', async () => {
    const q = new KeyedSerialQueue(() => {});
    const log: string[] = [];
    const block = deferred();
    const all = [
      q.push('A', async () => {
        await block.promise;
        log.push('t1');
      }, { tag: 'telemetry' }),
      q.push('A', async () => void log.push('t2'), { tag: 'telemetry' }),
      q.push('A', async () => void log.push('task'), { tag: 'task' }),
    ];
    await Promise.resolve();
    q.discard('A', 'telemetry');
    q.discard('B', 'telemetry'); // 列の無いキーは何もしない
    block.resolve();
    await Promise.all(all);
    expect(log).toEqual(['t1', 'task']);
  });

  test('時間切れ：終わらない処理を待たずに次へ進み、時間切れを onError に渡す。あとで失敗したことも渡す', async () => {
    const errors: unknown[] = [];
    const q = new KeyedSerialQueue((e) => errors.push(e), 20);
    const log: string[] = [];
    const stuck = deferred();
    void q.push('A', async () => {
      await stuck.promise;
      throw new Error('late');
    }, { tag: 'telemetry' });
    await q.push('A', async () => void log.push('next'));
    expect(log).toEqual(['next']);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toBeInstanceOf(QueueTimeoutError);
    stuck.resolve();
    await vi.waitFor(() => expect(errors).toHaveLength(2));
    expect((errors[1] as Error).message).toBe('late');
  });

  test('同期に例外を投げる処理でも列は止まらない', async () => {
    const errors: unknown[] = [];
    const q = new KeyedSerialQueue((e) => errors.push(e));
    const log: string[] = [];
    void q.push('A', (() => {
      throw new Error('sync');
    }) as () => Promise<void>);
    await q.push('A', async () => void log.push('next'));
    expect(log).toEqual(['next']);
    expect(errors).toHaveLength(1);
  });
});
