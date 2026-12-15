// spec/dispatch/task-list.feature の DISPATCH-190 のうち、運行管理システムが答えるところ。外の窓口（HTTP の API・DB）だけを通す
// 端末の側が、2つの一覧（未完了・終わったもの）を読んで「すべて」に示すところは、画面のテスト（frontend/src/features/dispatch/taskLoad.test.tsx）
import { expect, test } from 'vitest';
import { TaskStatus } from '@prisma/client';
import { givenTask, setupScenario, testDb } from '../../support';

const world = setupScenario();

const FINISHED = [TaskStatus.COMPLETED, TaskStatus.FAILED, TaskStatus.CANCELLED];
const fid = (i: number) => `F${String(i).padStart(3, '0')}`;

test('DISPATCH-190 端末の側が読む2つの一覧で、終わっていないタスクは全部、終わったタスクは終わった日時の新しい順に 100 件までが返る', async () => {
  // 割り当て待ちのタスクが 3 件
  for (const id of ['P1', 'P2', 'P3']) await givenTask({ id });
  // 完了・失敗・取り消し済みのタスクが合わせて 120 件あり、終わった日時はすべて違う（F001 が一番古い）
  await testDb().task.createMany({
    data: Array.from({ length: 120 }, (_, i) => ({
      id: fid(i + 1),
      title: `タスク${fid(i + 1)}`,
      status: FINISHED[i % 3],
      completedAt: new Date(Date.UTC(2026, 11, 1, 0, i)),
    })),
  });
  const operator = await world.api.loginAs('OPERATOR');

  // 端末の側は、未完了の一覧と終わったものの一覧を読む（frontend/src/shared/store/store.ts の loadTasks）
  const open = await operator.get<{ id: string }[]>('/tasks?view=active');
  const done = await operator.get<{ id: string }[]>('/tasks?view=done');

  expect(open.status).toBe(200);
  expect(done.status).toBe(200);
  // 割り当て待ちの 3 件が返る
  expect(open.body.map((t) => t.id).sort()).toEqual(['P1', 'P2', 'P3']);
  // 終わったタスクは、終わった日時の新しい 100 件（F120〜F021）が、この順に返る
  expect(done.body.map((t) => t.id)).toEqual(Array.from({ length: 100 }, (_, i) => fid(120 - i)));
  // 終わった日時の古い 20 件（F001〜F020）は、どちらにも返らない
  const all = new Set([...open.body, ...done.body].map((t) => t.id));
  for (let i = 1; i <= 20; i++) expect(all.has(fid(i))).toBe(false);
});
