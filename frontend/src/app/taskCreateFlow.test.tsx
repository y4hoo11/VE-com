// spec/dispatch/create-task.feature の DISPATCH-170・138・177・178。タスクを作るときに、端末の側が決めること
// （閲覧者に作る操作を出さない。作ったあと、続けて手動の割り当てに進むか。知らせる文）。
// 運行管理システムの側（権限で断る・割り当て待ちで保存する・自動割り当てがすぐ動く）は backend/test/scenarios/dispatch/create-task-flow.test.ts
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { api } from '../shared/api/api';
import { S } from '../shared/store/store';
import type { Role } from '../shared/store/data';
import { setActiveMap, setMapWaypoints } from '../shared/store/map';
import { Tasks } from '../features/dispatch/Tasks';
import { ModalHost } from './Modals';

const TASK_ID = 'a1b2c3d4-0000-4000-8000-000000000001';
const TASK_NO = TASK_ID.slice(0, 8); // 〈タスクの番号〉は、タスクの ID の先頭 8 文字

beforeEach(() => {
  vi.useFakeTimers();
  setActiveMap('demo_map');
  setMapWaypoints('demo_map', [
    { name: 'Dock-A', x: -3, y: -0.8, thetaDeg: 0, aliases: [], charger: false },
    { name: 'Dock-B', x: 0, y: -4, thetaDeg: 0, aliases: [], charger: false },
  ]);
  Object.assign(S, { tasks: [], toasts: [], modal: null });
  S.user = { id: 'u-tanaka', name: 'tanaka', role: 'OPERATOR' };
});

afterEach(() => {
  vi.runOnlyPendingTimers();
  vi.useRealTimers();
  vi.restoreAllMocks();
  setMapWaypoints('demo_map', []);
  Object.assign(S, { modal: null, toasts: [], tasks: [], user: { id: '', name: '', role: 'VIEWER' } });
  S.values.autoDispatch = 'ON';
});

/** 運行管理システムは、作ったタスクを割り当て待ちで返す */
function serverSavesPending() {
  return vi.spyOn(api, 'post').mockImplementation(async (_url: string, body?: unknown) => {
    const b = body as { title: string; startLocation: string; targetLocation: string; priority: number; autoAssign: boolean };
    return {
      data: {
        id: TASK_ID,
        title: b.title,
        status: 'PENDING',
        priority: b.priority,
        assignedVehicleId: null,
        startLocation: b.startLocation,
        targetLocation: b.targetLocation,
        scheduledAt: null,
        autoAssign: b.autoAssign,
        startedAt: null,
        completedAt: null,
        createdAt: new Date().toISOString(),
        createdByUser: { username: 'tanaka' },
      },
    } as never;
  });
}

/** 「新しいタスク」を開き、タイトル「部品運搬」、出発地 Dock-A、目的地 Dock-B を入れる */
function openCreateForm() {
  act(() => {
    S.modal = { kind: 'taskForm', mode: 'create', openedAt: Date.now() } as typeof S.modal;
  });
  render(<ModalHost />);
  fireEvent.change(screen.getByPlaceholderText('例: 部品トレイ搬送'), { target: { value: '部品運搬' } });
  const [start, target] = screen.getAllByRole('combobox') as HTMLSelectElement[];
  fireEvent.change(start, { target: { value: 'Dock-A' } });
  fireEvent.change(target, { target: { value: 'Dock-B' } });
}

const autoAssignBox = () => screen.getByRole('checkbox', { name: /自動割り当ての対象にする/ }) as HTMLInputElement;
const assignNextBox = () => screen.queryByRole('checkbox', { name: '作成したら、続けて車両を割り当てる' }) as HTMLInputElement | null;

async function submit(name: RegExp) {
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name }));
  });
}

test.each([
  ['閲覧者「yamada」', '示されない', { name: 'yamada', role: 'VIEWER' }, false],
  ['オペレーター「tanaka」', '示される', { name: 'tanaka', role: 'OPERATOR' }, true],
] as [string, string, { name: string; role: Role }, boolean][])('DISPATCH-170 %s がタスクの一覧を見ると、タスクを作る操作が%s', (_who, _shown, user, shown) => {
  S.user = { id: 'u1', ...user };

  render(<Tasks />);

  expect(screen.queryByRole('button', { name: /新しいタスク/ }) !== null).toBe(shown);
});

test('DISPATCH-138 設定「自動割り当て」が ON で、自動割り当ての対象として作ると、手動の割り当てに進まずに自動に任せる', async () => {
  S.values.autoDispatch = 'ON';
  const post = serverSavesPending();
  openCreateForm();

  // 自動割り当ての対象（初めの値）なので、続けて割り当てるかは聞かない
  expect(autoAssignBox().checked).toBe(true);
  expect(assignNextBox()).toBeNull();
  await submit(/^作成$/);

  expect(post).toHaveBeenCalledWith('/tasks', expect.objectContaining({ title: '部品運搬', startLocation: 'Dock-A', targetLocation: 'Dock-B', autoAssign: true }));
  // 割り当て待ちで保存され、手動の割り当てには進まない（作る画面を閉じる）
  expect(S.tasks.map((t) => ({ id: t.id, status: t.status }))).toEqual([{ id: TASK_ID, status: 'PENDING' }]);
  expect(S.modal).toBeNull();
  expect(S.toasts.map((t) => t.msg)).toEqual([`${TASK_NO} を作成しました（空いている車両に自動で割り当てます）`]);
});

test('DISPATCH-177 設定「自動割り当て」が OFF なら、作ったあとに、続けて手動の割り当てに進む（初めの値のまま）', async () => {
  S.values.autoDispatch = 'OFF';
  serverSavesPending();
  openCreateForm();

  // 作る前に、今は自動では割り当てないと示す。続けて割り当てるかの初めの値は「続けて割り当てる」
  expect(screen.getByText('設定「自動割り当て」が OFF のため、今は自動では割り当てません')).toBeTruthy();
  expect(assignNextBox()?.checked).toBe(true);
  await submit(/^作成して割り当てる$/);

  // 割り当て待ちで保存され、続けてそのタスクの手動の割り当てに進む（あとで割り当てることにしてもよい）
  expect(S.tasks.map((t) => ({ id: t.id, status: t.status }))).toEqual([{ id: TASK_ID, status: 'PENDING' }]);
  expect(S.modal).toMatchObject({ kind: 'assign', taskId: TASK_ID, fromCreate: true });
  expect(screen.getByRole('button', { name: 'あとで割り当てる' })).toBeTruthy();
});

test('DISPATCH-178 設定「自動割り当て」が ON で、自動割り当ての対象外として作ると、割り当てずに割り当て待ちのまま残す', async () => {
  S.values.autoDispatch = 'ON';
  const post = serverSavesPending();
  openCreateForm();

  fireEvent.click(autoAssignBox());
  // 続けて割り当てるかの初めの値は「続けて割り当てない」
  expect(assignNextBox()?.checked).toBe(false);
  await submit(/^作成$/);

  expect(post).toHaveBeenCalledWith('/tasks', expect.objectContaining({ autoAssign: false }));
  // 割り当て待ちで保存され、自動割り当ての対象外。手動の割り当てには進まない
  expect(S.tasks.map((t) => ({ id: t.id, status: t.status, autoAssign: t.autoAssign }))).toEqual([{ id: TASK_ID, status: 'PENDING', autoAssign: false }]);
  expect(S.modal).toBeNull();
  expect(S.toasts.map((t) => t.msg)).toEqual([`${TASK_NO} を作成しました（未割当）`]);
});
