import { describe, expect, test } from 'vitest';
import { KeyedSerialQueue } from './keyedSerialQueue';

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
});
