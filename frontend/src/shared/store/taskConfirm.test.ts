// spec/dispatch/task-list.feature の DISPATCH-157・188。中止・取り消しの前に、端末の側で確かめを求めること
// 確かめたあとに取り消す・車両に中止を送るのは、運行管理システムのシナリオのテスト（backend/test/scenarios/dispatch/cancel-task.test.ts）
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { api } from '../api/api';
import { S, askCancel } from './store';
import type { Phase, Task, TStatus, Vehicle } from './data';

const LOAD_NOTE = '荷物を積んでいる場合は、車両のところまで行って荷物を確認してください。';

const givenTask = (status: TStatus, vehicleId: string | null) => {
  S.tasks = [{ id: 'a1b2c3d4-0000-0000-0000-000000000000', no: 'a1b2c3d4', title: '部品運搬', status, vehicleId } as Task];
};
const givenVehicle = (phase: Phase | null, online = true) => {
  S.vehicles = [{ id: 'AGV-01', name: '1号機', online, taskId: S.tasks[0].id, phase } as Vehicle];
};
const confirmModal = () => {
  if (S.modal?.kind !== 'confirm') throw new Error('確かめが示されていない');
  return S.modal;
};

let del: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  vi.useFakeTimers(); // 確かめたあとの知らせ（4 秒で消える）を片付けるため
  del = vi.spyOn(api, 'delete').mockResolvedValue({ data: {} });
});

afterEach(() => {
  vi.runOnlyPendingTimers();
  vi.useRealTimers();
  vi.restoreAllMocks();
  S.tasks = [];
  S.vehicles = [];
  S.modal = null;
  S.toasts = [];
});

test.each([
  ['割り当て済み', '示されない', 'ASSIGNED', null],
  ['実行中（段階: 出発地へ移動中）', '示されない', 'IN_PROGRESS', 'TO_START'],
  ['実行中（段階: 荷積み中）', '示される', 'IN_PROGRESS', 'LOADING'],
  ['実行中（段階: 目的地へ移動中）', '示される', 'IN_PROGRESS', 'TO_TARGET'],
  ['実行中（段階: 荷降ろし中）', '示される', 'IN_PROGRESS', 'UNLOADING'],
] as const)('DISPATCH-157 %s のタスクを中止しようとすると、確かめを求め、荷物の確かめの文は %s', (_, shown, status, phase) => {
  const note = shown === '示される';
  givenTask(status, 'AGV-01');
  givenVehicle(phase);

  askCancel(S.tasks[0].id);

  const m = confirmModal();
  expect(m.title).toBe('タスクの中止');
  expect(m.body).toBe('a1b2c3d4「部品運搬」を中止します。1号機に中止の命令を送ります。');
  expect((m.detail ?? []).includes(LOAD_NOTE)).toBe(note);
  // 確かめるまで、タスクはそのままで、運行管理システムにも（車両にも）何も送らない
  expect(S.tasks[0].status).toBe(status);
  expect(del).not.toHaveBeenCalled();
});

test('DISPATCH-157 中止すると確かめたら、運行管理システムに中止を頼む', async () => {
  givenTask('IN_PROGRESS', 'AGV-01');
  givenVehicle('TO_TARGET');
  askCancel(S.tasks[0].id);

  confirmModal().onOk();
  await vi.runAllTimersAsync();

  expect(del).toHaveBeenCalledWith('/tasks/a1b2c3d4-0000-0000-0000-000000000000');
});

test('実行中で段階がまだ届いていないときは、念のため荷物の確かめを促す', () => {
  givenTask('IN_PROGRESS', 'AGV-01');
  givenVehicle(null);

  askCancel(S.tasks[0].id);

  expect(confirmModal().detail).toEqual([LOAD_NOTE]);
});

test('通信断の車両は、最後に届いた段階が出発地へ移動中でも、そのあと積んだかもしれないので荷物の確かめを促す', () => {
  givenTask('IN_PROGRESS', 'AGV-01');
  givenVehicle('TO_START', false);

  askCancel(S.tasks[0].id);

  expect(confirmModal().detail).toEqual([LOAD_NOTE]);
});

test('DISPATCH-188 割り当て待ちのタスクを取り消そうとすると、確かめを求め、確かめるまで取り消さない', async () => {
  givenTask('PENDING', null);

  askCancel(S.tasks[0].id);

  const m = confirmModal();
  expect(m.title).toBe('タスクの取り消し');
  expect(m.body).toBe('a1b2c3d4「部品運搬」を取り消します。');
  expect(m.detail).toBeUndefined();
  expect(S.tasks[0].status).toBe('PENDING');
  expect(del).not.toHaveBeenCalled();

  m.onOk();
  await vi.runAllTimersAsync();
  expect(del).toHaveBeenCalledWith('/tasks/a1b2c3d4-0000-0000-0000-000000000000');
});
