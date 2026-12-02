// 同時に起きる操作の順番を、DB の行のロックで起こす道具（docs/architecture.md の 16.1）。
// テストが別の接続でトランザクションを始めて行をロックし、backend の処理がそのロックで待たされたことを確かめてから放す。
// 時間のずれには頼らないので、どの順番も1回で確実に起こせる。
//   const lock = await lockRow('vehicles', 'A');               // 車両Aの行をロックする
//   const pending = operator.post('/dispatch/auto/run');      // backend は車両のロックで待つ
//   await waitForLockWaiters(/FROM vehicles .*FOR UPDATE/);   // 待っていることを確かめる
//   await lock.commit((tx) => tx.vehicle.update(...));        // ロックの中で書き換えてから放す
//   const res = await pending;
import type { Prisma } from '@prisma/client';
import { vi } from 'vitest';
import { testDb } from './db';

type Tx = Prisma.TransactionClient;

export interface HeldLock {
  /** ロックの中で change を書き込み、コミットしてロックを放す */
  commit(change?: (tx: Tx) => Promise<unknown>): Promise<void>;
}

const held = new Set<HeldLock>();

/**
 * テスト用の接続でトランザクションを始め、take でロックを取る（取り終わるまで待つ）。
 * commit するまで、同じ行に書き込む・ロックする backend の処理は待たされる
 */
export async function holdLock(take: (tx: Tx) => Promise<unknown>): Promise<HeldLock> {
  let taken!: () => void;
  let failed!: (e: unknown) => void;
  const ready = new Promise<void>((resolve, reject) => {
    taken = resolve;
    failed = reject;
  });
  let release!: (change: ((tx: Tx) => Promise<unknown>) | undefined) => void;
  const released = new Promise<((tx: Tx) => Promise<unknown>) | undefined>((resolve) => (release = resolve));

  const done = testDb().$transaction(
    async (tx) => {
      await take(tx);
      taken();
      const change = await released;
      if (change) await change(tx);
    },
    { maxWait: 5000, timeout: 30000 },
  );
  done.catch(failed);
  await ready;

  const lock: HeldLock = {
    async commit(change) {
      held.delete(lock);
      release(change);
      await done;
    },
  };
  held.add(lock);
  return lock;
}

/** 行を1つ SELECT … FOR UPDATE でロックする */
export function lockRow(table: 'vehicles' | 'tasks', id: string): Promise<HeldLock> {
  return holdLock((tx) => tx.$queryRawUnsafe(`SELECT id FROM "${table}" WHERE id = $1 FOR UPDATE`, id));
}

/** 放し忘れたロックを放す（テストが途中で落ちたとき。setupScenario がテストごとに呼ぶ） */
export async function releaseLocks() {
  await Promise.allSettled([...held].map((l) => l.commit()));
}

/**
 * backend の接続のうち、行のロックで待たされていて、実行中の文が pattern に合うものが count 個になるまで待つ。
 * 待っている文（pg_stat_activity の query）を返す
 */
export function waitForLockWaiters(pattern: RegExp, count = 1, timeout = 10000): Promise<string[]> {
  return vi.waitFor(
    async () => {
      const rows = await testDb().$queryRaw<{ query: string }[]>`
        SELECT query FROM pg_stat_activity
        WHERE datname = current_database() AND wait_event_type = 'Lock' AND pid <> pg_backend_pid()`;
      const matched = rows.map((r) => r.query).filter((q) => pattern.test(q));
      if (matched.length < count) {
        throw new Error(`ロックで待っている文が ${count} 個になりません（${pattern} に合うもの: ${matched.length} 個。待っている文: ${rows.map((r) => r.query).join(' / ') || 'なし'}）`);
      }
      return matched;
    },
    { timeout, interval: 20 },
  );
}

/** backend の接続のうち、実行中の文が pattern に合うものが無くなるまで待つ（ロックを放したあと、待っていた文が終わるのを待つ） */
export function waitForStatementsDone(pattern: RegExp, timeout = 10000): Promise<void> {
  return vi.waitFor(
    async () => {
      const rows = await testDb().$queryRaw<{ query: string }[]>`
        SELECT query FROM pg_stat_activity
        WHERE datname = current_database() AND state <> 'idle' AND pid <> pg_backend_pid()`;
      const running = rows.map((r) => r.query).filter((q) => pattern.test(q));
      if (running.length > 0) throw new Error(`まだ実行中の文があります: ${running.join(' / ')}`);
    },
    { timeout, interval: 20 },
  );
}
