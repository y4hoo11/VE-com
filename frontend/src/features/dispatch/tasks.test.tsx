// spec/dispatch/task-list.feature の DISPATCH-191。タスクの一覧（端末の側）が示すこと
import { render, screen } from '@testing-library/react';
import { afterEach, expect, test } from 'vitest';
import { S } from '../../shared/store/store';
import type { Task } from '../../shared/store/data';
import { Tasks } from './Tasks';

const pending = (t: Partial<Task>) =>
  ({ id: 'T1', no: 'T-001', title: '部品運搬', start: 'Dock-A', target: 'Dock-B', priority: 3, status: 'PENDING', autoAssign: true, autoNote: null, createdAt: 0, scheduledAt: null, progress: 0, vehicleId: null, ...t }) as Task;

afterEach(() => {
  S.tasks = [];
  S.values.autoDispatch = 'ON';
});

test('DISPATCH-191 設定「自動割り当て」が OFF なら、自動割り当ての対象で割り当て待ちのタスクに「自動割り当てが OFF です」と示す', () => {
  S.values.autoDispatch = 'OFF';
  S.tasks = [pending({})];

  render(<Tasks />);

  expect(screen.getByText('自動割り当てが OFF です')).toBeTruthy();
});

test('設定「自動割り当て」が ON なら、「自動割り当てが OFF です」とは示さず、待ちの理由を示す', () => {
  S.values.autoDispatch = 'ON';
  S.tasks = [pending({ autoNote: '空いている車両がありません' })];

  render(<Tasks />);

  expect(screen.queryByText('自動割り当てが OFF です')).toBeNull();
  expect(screen.getByText('自動：空いている車両がありません')).toBeTruthy();
});

test('自動割り当ての対象でないタスクは、OFF でも「手動で割り当て」と示す', () => {
  S.values.autoDispatch = 'OFF';
  S.tasks = [pending({ autoAssign: false })];

  render(<Tasks />);

  expect(screen.getByText('手動で割り当て')).toBeTruthy();
  expect(screen.queryByText('自動割り当てが OFF です')).toBeNull();
});

// ---------------------------------------------------------------
// DISPATCH-150・152・153・179・180・181。タスクの一覧の絞り込み・並び・探す・閲覧者
// ---------------------------------------------------------------
// 末尾に足すまとまりなので、使うものはここで読む（ファイルの頭をほかの作業と取り合わないため）
import { fireEvent } from '@testing-library/react';
import { vi } from 'vitest';
import { api } from '../../shared/api/api';
import { TS, type Role, type TStatus } from '../../shared/store/data';
import { DrawerHost } from '../fleet-monitoring/Drawer';

afterEach(() => {
  vi.restoreAllMocks();
  S.user = { id: '', name: '', role: 'VIEWER' };
  S.drawer = null;
});

const login = (name: string, role: Role) => {
  S.user = { id: name, name, role };
};

// 割り当て待ち・割り当て済み・実行中・完了・失敗・取り消し済みのタスクを1つずつ。タイトルは状態の名前にする
const SIX: TStatus[] = ['PENDING', 'ASSIGNED', 'IN_PROGRESS', 'COMPLETED', 'FAILED', 'CANCELLED'];
const oneOfEach = () => SIX.map((st, i) => pending({ id: `T${i}`, no: `T-00${i}`, title: TS[st], status: st, vehicleId: null }));

// 一覧に示されたタスクのタイトル（上から順に）
const shownTitles = () =>
  screen
    .getAllByRole('row')
    .slice(1)
    .map((r) => r.querySelectorAll('td')[1]?.textContent);

const tab = (label: string) => screen.getByRole('button', { name: new RegExp(`^${label}\\d+$`) });
const countOf = (label: string) => tab(label).querySelector('span')?.textContent;

test('DISPATCH-150 端末の側で、タスクの一覧を見ると、初めは「未完了」に絞り込み、割り当て待ち・割り当て済み・実行中のタスクだけを示す', () => {
  login('tanaka', 'OPERATOR');
  S.tasks = oneOfEach();

  render(<Tasks />);

  // 選ばれている絞り込みは、白い地で太字に示す
  expect(tab('未完了').className).toContain('font-bold');
  expect(countOf('未完了')).toBe('3');
  expect([...shownTitles()].sort()).toEqual(['割り当て待ち', '割り当て済み', '実行中'].sort());
  for (const t of ['完了', '失敗', '取り消し済み']) expect(shownTitles()).not.toContain(t);
});

test.each([
  ['すべて', ['割り当て待ち', '割り当て済み', '実行中', '完了', '失敗', '取り消し済み'], '6'],
  ['割り当て待ち', ['割り当て待ち'], '1'],
  ['実行中', ['割り当て済み', '実行中'], '2'],
  ['完了', ['完了'], '1'],
  ['失敗・取り消し済み', ['失敗', '取り消し済み'], '2'],
])('DISPATCH-179 端末の側で、タスクの一覧を「%s」に絞り込むと、それに当たる状態のタスクだけを示す', (label, shown, count) => {
  login('tanaka', 'OPERATOR');
  S.tasks = oneOfEach();
  render(<Tasks />);

  fireEvent.click(tab(label));

  expect(tab(label).className).toContain('font-bold');
  expect([...shownTitles()].sort()).toEqual([...shown].sort());
  expect(countOf(label)).toBe(count);
});

test('DISPATCH-180 端末の側で、タスクの一覧を文字で探すと、タスクの番号・タイトル・出発地・目的地にその文字を含むタスクだけを示す（英字の大小は区別しない）', () => {
  login('tanaka', 'OPERATOR');
  S.tasks = [
    pending({ id: 'a', no: 'aaaa0001', title: '部品運搬', start: 'Dock-A', target: 'Dock-B' }),
    pending({ id: 'b', no: 'bbbb0002', title: '空箱回収', start: 'Station-1', target: 'Dock-B' }),
  ];
  render(<Tasks />);
  expect(tab('未完了').className).toContain('font-bold');

  fireEvent.change(screen.getByPlaceholderText('ID・タイトル・地点で検索'), { target: { value: 'dock-a' } });

  expect(shownTitles()).toEqual(['部品運搬']);
});

test('DISPATCH-180 文字で探すと、タスクの番号・タイトル・目的地でも当たる', () => {
  login('tanaka', 'OPERATOR');
  S.tasks = [
    pending({ id: 'a', no: 'aaaa0001', title: '部品運搬', start: 'Dock-A', target: 'Dock-B' }),
    pending({ id: 'b', no: 'bbbb0002', title: '空箱回収', start: 'Station-1', target: 'Station-1' }),
  ];
  render(<Tasks />);
  const search = screen.getByPlaceholderText('ID・タイトル・地点で検索');

  fireEvent.change(search, { target: { value: 'BBBB' } });
  expect(shownTitles()).toEqual(['空箱回収']);
  fireEvent.change(search, { target: { value: '部品' } });
  expect(shownTitles()).toEqual(['部品運搬']);
  fireEvent.change(search, { target: { value: 'dock-b' } });
  expect(shownTitles()).toEqual(['部品運搬']);
});

test('DISPATCH-181 端末の側で、絞り込みに合うタスクが無ければ、「該当するタスクはありません」と示す', () => {
  login('tanaka', 'OPERATOR');
  S.tasks = [];

  render(<Tasks />);

  expect(screen.getByText('該当するタスクはありません')).toBeTruthy();
});

test('DISPATCH-152 端末の側で、タスクの一覧を「すべて」に絞り込むと、状態・優先度・作った日時の順に並べる', () => {
  login('tanaka', 'OPERATOR');
  const at = (hm: string) => new Date(`2026-12-03T${hm}:00`).getTime();
  S.tasks = [
    pending({ id: '1', title: 'T1', status: 'PENDING', priority: 5, createdAt: at('09:00') }),
    pending({ id: '2', title: 'T2', status: 'IN_PROGRESS', priority: 1, createdAt: at('08:00') }),
    pending({ id: '3', title: 'T3', status: 'ASSIGNED', priority: 3, createdAt: at('08:30') }),
    pending({ id: '4', title: 'T4', status: 'PENDING', priority: 5, createdAt: at('09:10') }),
    pending({ id: '5', title: 'T5', status: 'PENDING', priority: 2, createdAt: at('09:20') }),
    pending({ id: '6', title: 'T6', status: 'COMPLETED', priority: 5, createdAt: at('07:00') }),
  ];
  render(<Tasks />);

  fireEvent.click(tab('すべて'));

  expect(shownTitles()).toEqual(['T2', 'T3', 'T4', 'T1', 'T5', 'T6']);
});

// 「部品運搬」は割り当て待ち、「空箱回収」は実行中。詳しい内容に出す項目も持たせる
const partsAndBoxes = () =>
  [
    pending({ id: 'a', no: 'aaaa0001', title: '部品運搬', status: 'PENDING' }),
    pending({ id: 'b', no: 'bbbb0002', title: '空箱回収', status: 'IN_PROGRESS' }),
  ].map((t) => ({ ...t, createdBy: 'tanaka', startedAt: null, completedAt: null, history: [], historyLoaded: false }));

test('DISPATCH-153 閲覧者は、タスクの一覧と詳しい内容を見られるが、タスクを操作することは示されない', async () => {
  vi.spyOn(api, 'get').mockResolvedValue({ data: { histories: [] } }); // 詳しい内容を開くと、状態の変化の履歴を読む
  login('yamada', 'VIEWER');
  S.tasks = partsAndBoxes();
  render(
    <>
      <Tasks />
      <DrawerHost />
    </>,
  );

  expect([...shownTitles()].sort()).toEqual(['部品運搬', '空箱回収'].sort());
  fireEvent.click(screen.getByText('部品運搬'));
  await screen.findByText('履歴はありません');

  expect(screen.getAllByText('部品運搬').length).toBeGreaterThan(1); // 一覧と、詳しい内容
  for (const label of ['＋ 新しいタスク', '割り当て', '中止', '車両を割り当てる', '編集', '取り消し…']) {
    expect(screen.queryByRole('button', { name: label })).toBeNull();
  }
});

test('DISPATCH-153 の比べ：オペレーターには、同じ一覧と詳しい内容で、タスクを操作するボタンが示される', async () => {
  vi.spyOn(api, 'get').mockResolvedValue({ data: { histories: [] } });
  login('tanaka', 'OPERATOR');
  S.tasks = partsAndBoxes();
  render(
    <>
      <Tasks />
      <DrawerHost />
    </>,
  );

  fireEvent.click(screen.getByText('部品運搬'));
  await screen.findByText('履歴はありません');

  for (const label of ['＋ 新しいタスク', '割り当て', '中止', '車両を割り当てる', '編集', '取り消し…']) {
    expect(screen.getByRole('button', { name: label })).toBeTruthy();
  }
});
