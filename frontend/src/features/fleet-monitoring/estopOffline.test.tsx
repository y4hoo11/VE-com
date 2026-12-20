// spec/safety/emergency-stop.feature の SAFETY-057・014 のうち、端末の側で示すところ
// （通信断の車両の緊急停止のボタンを押せる・確認を求めない・「〜と知らせる」）。
// 運行管理システムが命令を送る・送り直す・記録を残すところは、運行管理システムのシナリオのテスト
// （backend/test/scenarios/fleet-monitoring/vehicle-status-estop-retry.test.ts・safety/emergency-broker-down.test.ts）が確かめる。
// ここでは、運行管理システムの API と Socket.IO の返事を偽物にし、車両の詳しい内容（VehiclePanel）の緊急停止のボタンを押す
import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { api } from '../../shared/api/api';
import { socket, type SocketAck } from '../../shared/api/socket';
import { endSession, S, startSession, veh } from '../../shared/store/store';
import { VehiclePanel } from './Drawer';

/** 通信断の AGV-01（表示名「1号機」） */
const AGV_01 = {
  id: 'AGV-01',
  name: '1号機',
  status: 'OFFLINE',
  batteryLevel: 90,
  currentX: 0,
  currentY: 0,
  currentTheta: 0,
  currentMapId: 'demo_map',
  lastHeartbeat: new Date().toISOString(),
  cameraUrl: null,
  camera2Url: null,
};

let reply: SocketAck = { ok: true };

beforeEach(() => {
  vi.spyOn(api, 'get').mockImplementation((async (url: string) => {
    if (url === '/vehicles') return { data: [AGV_01] };
    if (url === '/settings') return { data: { ops: {}, values: {}, changes: {} } };
    if (url === '/me' || url.startsWith('/maps/')) throw new Error('このテストでは使わない');
    return { data: [] };
  }) as typeof api.get);
  vi.spyOn(console, 'error').mockImplementation(() => {});
  (socket as { connected: boolean }).connected = true;
  vi.spyOn(socket, 'emit').mockImplementation(((event: string, _data: unknown, cb?: (res: SocketAck) => void) => {
    if (event === 'manual_emergency_stop') cb?.(reply);
    return socket;
  }) as typeof socket.emit);
});

afterEach(() => {
  endSession();
  vi.restoreAllMocks();
  (socket as { connected: boolean }).connected = false;
  reply = { ok: true };
  S.toasts = [];
  S.modal = null;
});

/** 「tanaka」がログインして、車両の詳しい内容（運行モニターで車両を選んだときの引き出し）を開く */
async function openVehicle() {
  startSession({ id: 'u-tanaka', username: 'tanaka', role: 'OPERATOR' }, () => {});
  await vi.waitFor(() => expect(veh('AGV-01')).toBeTruthy());
  render(<VehiclePanel v={veh('AGV-01')!} inDrawer />);
  return screen.getByRole('button', { name: '■ 1号機 を緊急停止' });
}

const toasts = () => S.toasts.map((t) => t.msg);

test('SAFETY-057 通信断の車両でも緊急停止のボタンを押せ、確認を求めずに命令を送り、「1号機 に緊急停止を送信しました」と知らせる', async () => {
  const button = await openVehicle();
  expect(veh('AGV-01')!.online).toBe(false);
  expect(button).toBeEnabled();

  fireEvent.click(button);

  await vi.waitFor(() => expect(toasts()).toEqual(['1号機 に緊急停止を送信しました']));
  expect(S.modal).toBeNull();
  expect(socket.emit).toHaveBeenCalledWith('manual_emergency_stop', { vehicleId: 'AGV-01' }, expect.any(Function));
});

test('SAFETY-014 車両との通信網につながっていないと返ってきたら、「1号機 の緊急停止: 車両との通信網につながっていないため、停止命令がまだ車両に届いていません」と知らせる', async () => {
  reply = { ok: false, error: '車両との通信網につながっていないため、停止命令がまだ車両に届いていません' };
  const button = await openVehicle();

  fireEvent.click(button);

  await vi.waitFor(() => expect(toasts()).toEqual(['1号機 の緊急停止: 車両との通信網につながっていないため、停止命令がまだ車両に届いていません']));
});
