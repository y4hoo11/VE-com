// spec/dispatch/create-task.feature の DISPATCH-174・192。タスクを作る画面（端末の側）が決めること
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
