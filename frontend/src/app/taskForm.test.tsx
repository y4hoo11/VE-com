// spec/dispatch/create-task.feature の DISPATCH-133・136・171〜172・174・176・192。タスクを作る画面（端末の側）が決めること
import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { api } from '../shared/api/api';
import { S } from '../shared/store/store';
import { setActiveMap, setMapWaypoints } from '../shared/store/map';
import { ModalHost } from './Modals';

beforeEach(() => {
  vi.useFakeTimers();
  setActiveMap('demo_map');
  setMapWaypoints('demo_map', [
    { name: 'Dock-A', x: -3, y: -0.8, thetaDeg: 0, aliases: [], charger: false },
    { name: 'Dock-B', x: 3, y: -0.8, thetaDeg: 0, aliases: [], charger: false },
  ]);
  S.tasks = [];
  S.modal = { kind: 'taskForm', mode: 'create', openedAt: Date.now() } as typeof S.modal;
});

afterEach(() => {
  vi.runOnlyPendingTimers();
  vi.useRealTimers();
  vi.restoreAllMocks();
  setMapWaypoints('demo_map', []);
  Object.assign(S, { modal: null, toasts: [], tasks: [] });
});

const selects = () => screen.getAllByRole('combobox') as HTMLSelectElement[];

test('DISPATCH-174 タスクを作り始めると、出発地と目的地はどちらも空で、優先度の初めの値は 3', () => {
  render(<ModalHost />);

  const [start, target] = selects();
  expect(start.value).toBe('');
  expect(target.value).toBe('');
  const priorities = screen.getAllByRole('button').filter((b) => /^[1-5]/.test(b.textContent ?? ''));
  expect(priorities.map((b) => b.textContent)).toEqual(['1 低', '2', '3', '4', '5 高']);
  expect(priorities[2].className).toContain('bg-blue-600');
  expect(screen.getByText('5 が最優先')).toBeTruthy();
});

test.each([
  ['目的地 Dock-B だけを選び、出発地は空', { target: 'Dock-B' }, '出発地を選んでください'],
  ['出発地 Dock-A だけを選び、目的地は空', { start: 'Dock-A' }, '目的地を選んでください'],
] as const)('DISPATCH-192 %s でタスクを作ろうとすると、「%s」と知らせ、タスクを作らない', (_, picked, msg) => {
  const post = vi.spyOn(api, 'post').mockResolvedValue({ data: {} });
  render(<ModalHost />);

  fireEvent.change(screen.getByPlaceholderText('例: 部品トレイ搬送'), { target: { value: '部品運搬' } });
  const [start, target] = selects();
  if ('start' in picked) fireEvent.change(start, { target: { value: picked.start } });
  if ('target' in picked) fireEvent.change(target, { target: { value: picked.target } });
  fireEvent.click(screen.getByRole('button', { name: /^作成/ }));

  expect(screen.getByText(msg)).toBeTruthy();
  expect(post).not.toHaveBeenCalled();
});

/** タイトルと地点を入れて「作成」を押す（地点は選ばなければ空のまま） */
function submitTask(title: string, picked: { start?: string; target?: string } = { start: 'Dock-A', target: 'Dock-B' }) {
  fireEvent.change(screen.getByPlaceholderText('例: 部品トレイ搬送'), { target: { value: title } });
  const [start, target] = selects();
  if (picked.start) fireEvent.change(start, { target: { value: picked.start } });
  if (picked.target) fireEvent.change(target, { target: { value: picked.target } });
  fireEvent.click(screen.getByRole('button', { name: /^作成/ }));
}

test.each([
  ['空', ''],
  ['空白3文字「   」', '   '],
])('DISPATCH-171 タイトルが%sなら、「タイトルを入力してください」と知らせ、タスクを作らない', (_, title) => {
  const post = vi.spyOn(api, 'post').mockResolvedValue({ data: {} });
  render(<ModalHost />);

  submitTask(title);

  expect(screen.getByText('タイトルを入力してください')).toBeTruthy();
  expect(post).not.toHaveBeenCalled();
});

test('DISPATCH-172 タイトルの前後の空白を取ってから、タスクを作る', () => {
  const post = vi.spyOn(api, 'post').mockResolvedValue({ data: {} });
  render(<ModalHost />);

  submitTask('  部品運搬  ');

  expect(post).toHaveBeenCalledWith('/tasks', expect.objectContaining({ title: '部品運搬' }));
});

test('DISPATCH-133 タイトルが 50 文字までなら作り、51 文字なら「タイトルは1〜50文字で入力してください」と知らせ、タスクを作らない', () => {
  const post = vi.spyOn(api, 'post').mockResolvedValue({ data: {} });
  render(<ModalHost />);

  submitTask('あ'.repeat(51));
  expect(screen.getByText('タイトルは1〜50文字で入力してください')).toBeTruthy();
  expect(post).not.toHaveBeenCalled();

  submitTask('あ'.repeat(50));
  expect(post).toHaveBeenCalledWith('/tasks', expect.objectContaining({ title: 'あ'.repeat(50) }));
});

test('DISPATCH-136 出発地と目的地が同じなら、「出発地と目的地が同じです」と知らせ、タスクを作らない', () => {
  const post = vi.spyOn(api, 'post').mockResolvedValue({ data: {} });
  render(<ModalHost />);

  submitTask('部品運搬', { start: 'Dock-A', target: 'Dock-A' });

  expect(screen.getByText('出発地と目的地が同じです')).toBeTruthy();
  expect(post).not.toHaveBeenCalled();
});

test('DISPATCH-176 出発地と目的地に選べるのは、使用する地図の地点だけである', () => {
  setMapWaypoints('demo_map', [
    { name: 'Dock-A', x: -3, y: -0.8, thetaDeg: 0, aliases: [], charger: false },
    { name: 'Dock-B', x: 3, y: -0.8, thetaDeg: 0, aliases: [], charger: false },
    { name: 'Station-1', x: 0, y: 1, thetaDeg: 0, aliases: [], charger: false },
  ]);
  // 使用していない地図の地点は選べない
  setMapWaypoints('other_map', [{ name: 'Dock-Z', x: 1, y: 1, thetaDeg: 0, aliases: [], charger: false }]);
  render(<ModalHost />);

  for (const select of selects()) {
    const names = [...select.options].map((o) => o.value).filter(Boolean);
    expect(names).toEqual(['Dock-A', 'Dock-B', 'Station-1']);
  }
  setMapWaypoints('other_map', []);
});
