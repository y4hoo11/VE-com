// spec/dispatch/task-list.feature の DISPATCH-189・160・159。手動の割り当てで車両を選ぶときに、端末の側で示すこと
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { api } from '../api/api';
import { S, candidates, startTask } from './store';
import { setActiveMap, setMapWaypoints } from './map';
import type { Task, Vehicle } from './data';

const vehicle = (v: Partial<Vehicle>) =>
  ({ id: 'AGV-01', name: '1号機', x: 0, y: 0, status: 'IDLE', battery: 80, online: true, taskId: null, mode: 'IDLE', ...v }) as Vehicle;

beforeEach(() => {
  // 知らせは 4 秒後に消える（setTimeout）。テストのあとに残らないよう、偽の時計で走らせて片付ける
  vi.useFakeTimers();
  setActiveMap('demo_map');
  setMapWaypoints('demo_map', [{ name: 'Dock-A', x: -3, y: -0.8, thetaDeg: 0, aliases: [], charger: false }]);
  S.ops.battMin = 20;
  S.tasks = [{ id: 'T1', title: '部品運搬', start: 'Dock-A', status: 'PENDING' } as Task];
});

afterEach(() => {
  vi.runOnlyPendingTimers();
  vi.useRealTimers();
  vi.restoreAllMocks();
  S.toasts = [];
  setMapWaypoints('demo_map', []);
  S.tasks = [];
  S.vehicles = [];
});

test.each([
  ['通信断', { online: false }, '通信断'],
  ['異常停止中', { status: 'ERROR' }, '異常停止中'],
  ['作業中（電池 80%）で、ほかのタスク（実行中）の担当車両', { status: 'RUNNING', taskId: 'T2', mode: 'TASK' }, 'ほかのタスクを担当中'],
  ['待機中（電池 19%）', { battery: 19 }, '電池が少ない（20% 未満）'],
] as const)('DISPATCH-189 1号機が %s なら、「割り当てできません：〈理由〉」の理由は「%s」で、選べない', (_, v, reason) => {
  S.vehicles = [vehicle(v as Partial<Vehicle>)];

  const { list, rec } = candidates('T1');

  expect(list[0].ng).toBe(reason);
  // 選べない車両は、初めから選ばれていない
  expect(rec).toBeNull();
});

test('DISPATCH-160 出発地からの直線距離が一番近い 1号機を「おすすめ（最寄り）」にし、距離は約 4.2 m と約 5.0 m', () => {
  S.vehicles = [vehicle({ id: 'AGV-01', name: '1号機', x: 0, y: 2.2 }), vehicle({ id: 'AGV-02', name: '2号機', x: -3, y: 4.2 })];

  const { list, rec } = candidates('T1');

  expect(rec).toBe('AGV-01');
  expect(list.map((c) => c.dist?.toFixed(1))).toEqual(['4.2', '5.0']);
});

test('DISPATCH-160 距離が同じなら、自動割り当てと同じく電池の多い車両を勧める', () => {
  S.vehicles = [vehicle({ id: 'AGV-01', x: 0, y: -0.8, battery: 40 }), vehicle({ id: 'AGV-02', x: -6, y: -0.8, battery: 90 })];

  expect(candidates('T1').rec).toBe('AGV-02');
});

test('DISPATCH-159 タスクを持たずに Dock-B へ移動している 1号機は「移動中（Dock-B へ）」と示し、選べる。選んで割り当てると、1号機への割り当てを頼む', async () => {
  // Given 1号機（電池 80%）は作業中で、タスクを持っておらず、定期報告の行き先が Dock-B である
  S.vehicles = [vehicle({ status: 'RUNNING', taskId: null, mode: 'GOTO', goal: 'Dock-B' })];
  const post = vi.spyOn(api, 'post').mockResolvedValue({ data: {} });

  const { list, rec } = candidates('T1');

  // Then 1号機は「移動中（Dock-B へ）」と示される
  expect(list[0].moving).toBe('移動中（Dock-B へ）');
  // And 1号機は選べる（選べない理由が無い）
  expect(list[0].ng).toBeNull();
  // 自動割り当てと同じく、作業中の車両は「おすすめ（最寄り）」にせず、初めから選んでおかない（DISPATCH-160）
  expect(rec).toBeNull();

  // And 1号機を選んで割り当てると、1号機への割り当てを運行管理システムに頼む（運行管理システムは作業中の車両への手動の割り当てを受け付ける。DISPATCH-053）
  await startTask('T1', 'AGV-01');
  expect(post).toHaveBeenCalledWith('/tasks/assign', { taskId: 'T1', vehicleId: 'AGV-01' });
});
