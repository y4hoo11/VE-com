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
