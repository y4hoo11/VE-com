// spec/safety/emergency-stop.feature の SAFETY-040・042・043（デモの間は実機を示さず、命令も送らない。次に開いたときはデモにしない）
// 運行管理システムへの頼み（REST API）は、api の標準の送り先（api.defaults.adapter）を差し替えて数える。
// デモの間は、api.ts がデモの送り先（demoAdapter）に差し替えるので、標準の送り先には届かない
import { render, screen } from '@testing-library/react';
import type { AxiosAdapter } from 'axios';
import { createElement } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { AlertBanner } from '../../app/Shell';
import { endSession, estop, S, setDemoMode, startSession, veh } from '../store/store';
import type { Vehicle } from '../store/data';
import { api } from './api';
import { setDemoEnabled } from './demo';
import { socket } from './socket';

const realAdapter = api.defaults.adapter;
const serverRequests = vi.fn<AxiosAdapter>(() => new Promise(() => {})); // 運行管理システムへの頼み。返事はしない

beforeEach(() => {
  serverRequests.mockClear();
  api.defaults.adapter = serverRequests;
  vi.spyOn(socket, 'emit');
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  setDemoEnabled(false); // デモの車両を動かす時計を止める
  endSession();
  Object.assign(S, { demo: false, server: false, toasts: [] });
  api.defaults.adapter = realAdapter;
  localStorage.clear();
  vi.restoreAllMocks();
  vi.resetModules();
});

// 「tanaka」がログインし、端末をデモに切り替える。デモの車両を読み終えるまで待つ
async function loginAndSwitchToDemo() {
  startSession({ username: 'tanaka', role: 'OPERATOR' }, () => {});
  setDemoMode(true);
  await vi.waitFor(() => expect(veh('AGV-91')).toBeDefined());
}

test('SAFETY-040 デモの間に AGV-91 を緊急停止しても、運行管理システムにも実機にも何も送らず、AGV-91 はすぐ異常停止中になり、記録に「Web画面から緊急停止しました」が出る', async () => {
  await loginAndSwitchToDemo();
  expect(veh('AGV-91')).toMatchObject({ name: 'デモ1号機', status: 'RUNNING' });
  serverRequests.mockClear();

  await estop('AGV-91');

  // 運行管理システムにも、どの実機にも、何も送られない
  expect(socket.emit).not.toHaveBeenCalled();
  expect(serverRequests).not.toHaveBeenCalled();
  // 車両からの知らせを待たずに、異常停止中になる
  expect(veh('AGV-91')?.status).toBe('ERROR');
  expect(S.logs.find((l) => l.vid === 'AGV-91')).toMatchObject({ level: 'ERROR', message: 'Web画面から緊急停止しました' });
  // デモ中であることと、送られないことが示されている
  render(createElement(AlertBanner));
  expect(screen.getByText('デモモード')).toBeInTheDocument();
  expect(screen.getByText('操作は運行管理システム・実機に送られません。')).toBeInTheDocument();
});

test('SAFETY-042 デモの間は、作業中の実機 AGV-01 を示さず、デモの中の車両だけを示す', async () => {
  // 実機の AGV-01 は作業中で、画面に示されている
  S.vehicles = [{ id: 'AGV-01', name: '1号機', online: true, status: 'RUNNING' } as Vehicle];

  await loginAndSwitchToDemo();
  // デモの間に、実機の AGV-01 の様子が運行管理システムから届いても示さない
  for (const f of socket.listeners('vehicle:update')) f({ id: 'AGV-01', status: 'RUNNING', online: true });

  expect(S.vehicles.map((v) => v.id).sort()).toEqual(['AGV-91', 'AGV-92', 'AGV-93', 'AGV-94']);
  expect(veh('AGV-01')).toBeUndefined();
  expect(serverRequests).not.toHaveBeenCalled();
});

test('SAFETY-043 デモのまま閉じた端末で次に開くと、デモではなく、運行管理システムから読んだ実機の車両を示す', async () => {
  await loginAndSwitchToDemo();
  setDemoEnabled(false); // 画面を閉じる（デモの時計も止まる）

  // 同じ端末（ブラウザに覚えた設定はそのまま）で、画面を開き直す
  vi.resetModules();
  const next = await import('../store/store');
  const nextApi = await import('./api');
  const nextDemo = await import('./demo');
  const answer = vi.fn<AxiosAdapter>(async (config) => ({
    data: config.url === '/vehicles' ? [{ id: 'AGV-01', name: '1号機', status: 'RUNNING' }] : [],
    status: 200,
    statusText: 'OK',
    headers: {},
    config,
  }));
  nextApi.api.defaults.adapter = answer;
  next.startSession({ username: 'tanaka', role: 'OPERATOR' }, () => {});

  expect(next.S.demo).toBe(false);
  expect(nextDemo.isDemo()).toBe(false);
  await vi.waitFor(() => expect(next.veh('AGV-01')).toBeDefined());
  expect(answer).toHaveBeenCalledWith(expect.objectContaining({ url: '/vehicles' }));
  expect(next.S.vehicles.map((v) => v.id)).toEqual(['AGV-01']);
  next.endSession();
});
