// spec/dispatch/task-list.feature の DISPATCH-190。端末の側が、タスクの一覧をどう読んで示すか
// 運行管理システムが終わったものを 100 件までに絞るところは、運行管理システムのシナリオのテスト
// （backend/test/scenarios/dispatch/task-list-all.test.ts）が確かめる
import { fireEvent, render, screen } from '@testing-library/react';
import type { AxiosRequestConfig } from 'axios';
import { afterEach, expect, test, vi } from 'vitest';
import { api } from '../../shared/api/api';
import { S, loadTasks } from '../../shared/store/store';
import { Tasks } from './Tasks';

type Row = { id: string; title: string; status: string; completedAt: string | null; createdAt: string };

const FINISHED = ['COMPLETED', 'FAILED', 'CANCELLED'];
const row = (id: string, status: string, completedAt: string | null): Row => ({
  id,
  title: `タスク${id}`, // 一覧はタスクの番号（ID の先頭 8 文字）も示すので、タイトルは ID と違う文にする
  status,
  completedAt,
  createdAt: '2026-12-01T00:00:00.000Z',
});

// 割り当て待ちが 3 件、終わったものが 120 件（終わった日時はすべて違う。F001 が一番古い）
const rows: Row[] = [
  ...[1, 2, 3].map((i) => row(`P${i}`, 'PENDING', null)),
  ...Array.from({ length: 120 }, (_, i) => row(`F${String(i + 1).padStart(3, '0')}`, FINISHED[i % 3], new Date(Date.UTC(2026, 11, 1, 0, i)).toISOString())),
];

// 運行管理システムの一覧（backend の taskQueries.ts）と同じに答える偽物
type Params = { view?: string; includeCancelled?: boolean };
const server = (params: Params = {}) => {
  if (params.view === 'active') return rows.filter((r) => !FINISHED.includes(r.status));
  if (params.view === 'done') {
    return rows
      .filter((r) => FINISHED.includes(r.status))
      .sort((a, b) => b.completedAt!.localeCompare(a.completedAt!))
      .slice(0, 100);
  }
  return params.includeCancelled ? rows : rows.filter((r) => r.status !== 'CANCELLED');
};

afterEach(() => {
  vi.restoreAllMocks();
  S.tasks = [];
});

test('DISPATCH-190 タスクの一覧を「すべて」に絞り込むと、終わっていないタスクは全部、終わったタスクは終わった日時の新しい順に 100 件までを示す', async () => {
  vi.spyOn(api, 'get').mockImplementation(async (_url: string, config?: AxiosRequestConfig) => ({ data: server(config?.params as Params) }));

  await loadTasks();
  render(<Tasks />);
  fireEvent.click(screen.getByRole('button', { name: /^すべて/ }));

  for (const t of ['P1', 'P2', 'P3']) expect(screen.getByText(`タスク${t}`)).toBeTruthy();
  const shown = Array.from({ length: 120 }, (_, i) => `F${String(i + 1).padStart(3, '0')}`).filter((t) => screen.queryByText(`タスク${t}`));
  // 終わった日時の新しい 100 件（F021〜F120）だけを示し、古い 20 件（F001〜F020）は示さない
  expect(shown).toEqual(Array.from({ length: 100 }, (_, i) => `F${String(i + 21).padStart(3, '0')}`));
});

test('一覧を読むあいだに終わったタスクが、未完了と終わったものの両方に入っていても、1つだけ示す（終わったほうを使う）', async () => {
  vi.spyOn(api, 'get').mockImplementation(async (_url: string, config?: AxiosRequestConfig) => ({
    data: (config?.params as Params | undefined)?.view === 'active' ? [row('X1', 'IN_PROGRESS', null)] : [row('X1', 'COMPLETED', '2026-12-01T01:00:00.000Z')],
  }));

  await loadTasks();

  expect(S.tasks.map((t) => [t.id, t.status])).toEqual([['X1', 'COMPLETED']]);
});
