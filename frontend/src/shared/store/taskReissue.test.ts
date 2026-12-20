// spec/dispatch/task-list.feature の DISPATCH-158。再発行の前に、端末の側で確かめを求める。
// 新しいタスクを割り当て待ちで保存することは、運行管理システムのシナリオのテスト（backend/test/scenarios/dispatch/ の DISPATCH-120〜125）が確かめる
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { api } from '../api/api';
import { S, askReissue } from './store';
import type { Task } from './data';

// 知らせは 4 秒後に消える（setTimeout）。テストのあとに残らないよう、偽の時計で走らせて片付ける
beforeEach(() => {
  vi.useFakeTimers();
  S.tasks = [{ id: 'T1', no: 'T1', title: '部品運搬', status: 'FAILED' } as Task];
});

afterEach(() => {
  vi.runOnlyPendingTimers();
  vi.useRealTimers();
  vi.restoreAllMocks();
  S.tasks = [];
  S.toasts = [];
  S.modal = null;
});

test('DISPATCH-158 失敗のタスクを再発行しようとすると、「タスクの再発行」の確かめを示し、確かめるまで新しいタスクを作らない。確かめたら作り、「再発行しました」と知らせる', async () => {
  const post = vi.spyOn(api, 'post').mockResolvedValue({ data: {} });

  // When「tanaka」が「部品運搬」を再発行しようとする
  askReissue('T1');

  // Then「tanaka」に「タスクの再発行」として「〈元のタスクの番号〉「部品運搬」を再発行します。」と示される
  expect(S.modal).toMatchObject({ kind: 'confirm', title: 'タスクの再発行', body: 'T1「部品運搬」を再発行します。' });
  // 取り消し（DISPATCH-188）にそろえ、荷物を確かめるよう促す文は付けない
  if (S.modal?.kind !== 'confirm') throw new Error('確かめが出ていない');
  expect(S.modal.detail).toBeUndefined();
  // And「tanaka」が再発行すると確かめるまで、新しいタスクは作られない
  expect(post).not.toHaveBeenCalled();

  // And「tanaka」が確かめたら、新しいタスクを作るよう運行管理システムに頼む
  S.modal.onOk();
  await vi.waitFor(() => expect(S.toasts.map((t) => t.msg)).toEqual(['T1「部品運搬」を再発行しました']));
  expect(post).toHaveBeenCalledWith('/tasks/T1/reissue');
});
