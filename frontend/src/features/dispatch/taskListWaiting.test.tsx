// spec/dispatch/task-list.feature の DISPATCH-154・185 の、端末の側。タスクの一覧と詳しい内容（横から出てくるパネル）が示すこと。
// 運行管理システムが返す一覧の本文（autoAssign・autoDispatchNote）は、backend/test/scenarios/dispatch/task-list.test.ts で確かめる
import { render, screen } from '@testing-library/react';
import { afterEach, expect, test } from 'vitest';
import { S } from '../../shared/store/store';
import type { Task } from '../../shared/store/data';
import { DrawerHost } from '../fleet-monitoring/Drawer';
import { Tasks } from './Tasks';

const NOTE_SCHEDULED = '予定日時になったら割り当てます';

const pending = (t: Partial<Task>) =>
  ({
    id: 'T1',
    no: 'T1',
    title: '部品運搬',
    start: 'Dock-A',
    target: 'Dock-B',
    priority: 3,
    status: 'PENDING',
    vehicleId: null,
    createdBy: 'tanaka',
    createdAt: 0,
    scheduledAt: null,
    autoAssign: true,
    autoNote: null,
    startedAt: null,
    completedAt: null,
    progress: null,
    history: [],
    historyLoaded: true,
    ...t,
  }) as Task;

afterEach(() => {
  S.tasks = [];
  S.drawer = null;
  S.values.autoDispatch = 'ON';
});

test('DISPATCH-154 予定日時がまだ来ていないタスクには、待ちの理由「予定日時になったら割り当てます」を示す', () => {
  S.values.autoDispatch = 'ON';
  S.tasks = [pending({ autoAssign: true, scheduledAt: Date.now() + 60 * 60 * 1000, autoNote: NOTE_SCHEDULED })];
  S.drawer = { type: 'task', id: 'T1' };

  render(
    <>
      <Tasks />
      <DrawerHost />
    </>,
  );

  // タスクの一覧で、「部品運搬」の待ちの理由として「予定日時になったら割り当てます」が示される
  expect(screen.getByText(`自動：${NOTE_SCHEDULED}`)).toBeTruthy();
  // 「部品運搬」の詳しい内容で、自動割り当ては「対象（予定日時になったら割り当てます）」と示される
  expect(screen.getByText(`対象（${NOTE_SCHEDULED}）`)).toBeTruthy();
});

test('DISPATCH-185 自動割り当ての対象外のタスクには、待ちの理由の代わりに「手動で割り当て」と示す', () => {
  S.values.autoDispatch = 'ON';
  S.tasks = [pending({ autoAssign: false, autoNote: null })];
  S.drawer = { type: 'task', id: 'T1' };

  render(
    <>
      <Tasks />
      <DrawerHost />
    </>,
  );

  // タスクの一覧で、「部品運搬」に「手動で割り当て」と示され、待ちの理由は示されない
  expect(screen.getByText('手動で割り当て')).toBeTruthy();
  expect(screen.queryByText(/^自動：/)).toBeNull();
  // 「部品運搬」の詳しい内容で、自動割り当ては「対象外（人が割り当てる）」と示される
  expect(screen.getByText('対象外（人が割り当てる）')).toBeTruthy();
});
