// spec/safety/emergency-stop.feature の SAFETY-050・051（キー操作で誤って止めない・小窓を開いたままでも全車停止できる）
// 画面の全体（App）を描いて確かめる。ページの中身はここでは要らないので、空のものに差し替える
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { api } from '../shared/api/api';
import { socket, type SocketAck } from '../shared/api/socket';
import { openModal, S, veh } from '../shared/store/store';
import type { Vehicle } from '../shared/store/data';
import App from './App';

// 「tanaka」がログインしている（ログインの画面とリアルタイム通信は使わない）
vi.mock('../features/auth/AuthContext', () => {
  const user = { username: 'tanaka', role: 'OPERATOR' };
  const logout = () => {};
  return { AuthProvider: ({ children }: { children: React.ReactNode }) => children, useAuth: () => ({ user, logout }) };
});
vi.mock('../features/fleet-monitoring/Monitor', () => ({ Monitor: () => null }));
vi.mock('../features/fleet-monitoring/VehicleDetail', () => ({ VehicleDetail: () => null }));
vi.mock('../features/fleet-monitoring/Drawer', () => ({ DrawerHost: () => null }));
vi.mock('../features/fleet-monitoring/Logs', () => ({ Logs: () => null }));
vi.mock('../features/dispatch/Tasks', () => ({ Tasks: () => null }));
vi.mock('../features/map/MapPage', () => ({ MapPage: () => null }));
vi.mock('../features/settings/Settings', () => ({ Settings: () => null }));

beforeEach(() => {
  // 運行管理システムからの読み込みは返事をしない（車両はテストで置く）
  vi.spyOn(api, 'get').mockReturnValue(new Promise(() => {}));
  (socket as { connected: boolean }).connected = true;
  vi.spyOn(socket, 'emit').mockImplementation(((_event: string, _data: unknown, cb: (res: SocketAck) => void) => {
    cb({ ok: true });
    return socket;
  }) as typeof socket.emit);
});

afterEach(() => {
  vi.restoreAllMocks();
  (socket as { connected: boolean }).connected = false;
  Object.assign(S, { vehicles: [], modal: null, toasts: [] });
  window.location.hash = '';
});

// 「tanaka」が AGV-01 の様子（車両の詳細のページ）を見ている。AGV-01 は作業中
function showAgv01() {
  window.location.hash = '#/vehicles/AGV-01';
  render(<App />);
  act(() => {
    S.vehicles = [{ id: 'AGV-01', name: '1号機', online: true, status: 'RUNNING' } as Vehicle];
  });
}

const estopSent = () => vi.mocked(socket.emit).mock.calls.filter(([event]) => event === 'manual_emergency_stop');
const space = { key: ' ', code: 'Space' };

test('（比べるため）AGV-01 の様子を見ていて、ほかの操作をしていないときにスペースキーを押すと、AGV-01 に緊急停止の命令を送る', () => {
  showAgv01();

  fireEvent.keyDown(document.body, space);

  expect(estopSent()).toEqual([['manual_emergency_stop', { vehicleId: 'AGV-01' }, expect.any(Function)]]);
});

test('SAFETY-050 AGV-01 の様子を見ている人が、タスクのタイトルに「部品 運搬」（空白を含む）と書いても、緊急停止はかからない', () => {
  showAgv01();
  act(() => openModal({ kind: 'taskForm', mode: 'create' }));
  const title = screen.getByPlaceholderText('例: 部品トレイ搬送');
  title.focus();

  // 1文字ずつ打つ。空白はスペースキー
  for (const ch of '部品 運搬') fireEvent.keyDown(title, ch === ' ' ? space : { key: ch });
  fireEvent.change(title, { target: { value: '部品 運搬' } });

  expect(title).toHaveValue('部品 運搬');
  expect(estopSent()).toEqual([]);
  expect(veh('AGV-01')?.status).toBe('RUNNING');
});

test('SAFETY-050 AGV-01 の様子を見ている人が、ほかの確認にスペースキーで答えても、緊急停止はかからない', () => {
  showAgv01();
  const onOk = vi.fn();
  act(() => openModal({ kind: 'confirm', title: 'タスクの中止', body: 'タスクを中止しますか', ok: '中止する', onOk }));
  const ok = screen.getByRole('button', { name: '中止する' });
  ok.focus();

  // ボタンを選んでスペースキーを押すと、ブラウザはそのボタンを押したことにする
  fireEvent.keyDown(ok, space);
  fireEvent.click(ok);

  expect(onOk).toHaveBeenCalledTimes(1);
  expect(estopSent()).toEqual([]);
  expect(veh('AGV-01')?.status).toBe('RUNNING');
});

test('SAFETY-051 タスクを作る途中で、作るのをやめずに全車両を一度に緊急停止すると、AGV-01 に緊急停止の命令を送る', async () => {
  showAgv01();
  act(() => openModal({ kind: 'taskForm', mode: 'create' }));
  fireEvent.change(screen.getByPlaceholderText('例: 部品トレイ搬送'), { target: { value: '部品運搬' } });

  // 「全車停止」は、小窓の暗い背景より前に出ている（小窓を閉じなくても押せる）
  const stopAll = screen.getByRole('button', { name: '■ 全車停止' });
  const backdrop = document.querySelector('.fixed.inset-0');
  const z = (el: Element | null) => Number(el?.className.match(/z-\[(\d+)\]/)?.[1]);
  expect(z(stopAll.closest('header'))).toBeGreaterThan(z(backdrop));

  await act(async () => fireEvent.click(stopAll));

  expect(estopSent()).toEqual([['manual_emergency_stop', { vehicleId: 'AGV-01' }, expect.any(Function)]]);
  // タスクを作る小窓は開いたままで、書きかけのタイトルも残っている
  expect(S.modal?.kind).toBe('taskForm');
  expect(screen.getByPlaceholderText('例: 部品トレイ搬送')).toHaveValue('部品運搬');
});
