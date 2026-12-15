// spec/fleet-monitoring/vehicle-reports.feature のうち、端末の側で示すところ（FLEET-080・082 の「〜と示される」）。
// 運行管理システムが保存する・画面に知らせるところは、運行管理システムのシナリオのテスト
// （backend/test/scenarios/fleet-monitoring/vehicle-reports.test.ts）が確かめる。
// ここでは、運行管理システムの API と Socket.IO の知らせを偽物にし、車両の詳しい内容（VehiclePanel）に示される文を見る
import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { api } from '../../shared/api/api';
import { socket } from '../../shared/api/socket';
import { endSession, S, startSession, veh } from '../../shared/store/store';
import { VehiclePanel } from './Drawer';

/** 運行管理システムが返す車両の一覧（GET /api/vehicles）。速さ・自己位置の確かさ・ラズパイの温度は入っていない（FLEET-082） */
const AGV_01 = {
  id: 'AGV-01',
  name: '1号機',
  status: 'IDLE',
  batteryLevel: 90,
  currentX: -3,
  currentY: -0.8,
  currentTheta: 0,
  currentMapId: 'demo_map',
  lastHeartbeat: new Date().toISOString(),
  cameraUrl: null,
  camera2Url: null,
};

beforeEach(() => {
  vi.spyOn(api, 'get').mockImplementation((async (url: string) => {
    if (url === '/vehicles') return { data: [AGV_01] };
    if (url === '/settings') return { data: { ops: {}, values: {}, changes: {} } };
    if (url === '/me' || url.startsWith('/maps/')) throw new Error('このテストでは使わない');
    return { data: [] };
  }) as typeof api.get);
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  endSession();
  vi.restoreAllMocks();
  S.toasts = [];
});

/** ログインして、運行管理システムから車両を読み込む（画面を開いた・読み込み直したときと同じ） */
async function openScreen() {
  startSession({ id: 'u-tanaka', username: 'tanaka', role: 'OPERATOR' }, () => {});
  await vi.waitFor(() => expect(veh('AGV-01')).toBeTruthy());
  return render(<VehiclePanel v={veh('AGV-01')!} />);
}

/** 運行管理システムから、車両の写しが変わったという知らせ（vehicle:update）が届く */
function receiveVehicleUpdate(payload: Record<string, unknown>) {
  act(() => {
    for (const listener of socket.listeners('vehicle:update')) listener(payload);
  });
}

/** 車両データの、その項目に示されている文 */
const shown = (label: string) => screen.getByText(label, { selector: 'dt' }).nextElementSibling?.textContent;

test('FLEET-080 定期報告の位置 (2.25, 1)・向き 1.57 が届いたら、位置は「x 2.25 / y 1.00 m」、向きは「90°」と示す', async () => {
  await openScreen();
  expect(shown('位置')).toBe('x -3.00 / y -0.80 m');

  receiveVehicleUpdate({ id: 'AGV-01', status: 'IDLE', batteryLevel: 75, currentX: 2.25, currentY: 1, currentTheta: 1.57, currentMapId: 'demo_map' });

  expect(shown('位置')).toBe('x 2.25 / y 1.00 m');
  expect(shown('向き')).toBe('90°');
});

test('FLEET-082 速さ・自己位置の確かさ・ラズパイの温度は、届いたときに示し、読み込み直すと次の定期報告が届くまで「—」と示す', async () => {
  const view = await openScreen();

  receiveVehicleUpdate({ id: 'AGV-01', status: 'IDLE', telemetry: { speed: 0.3, locQuality: 0.9, piTemp: 45.2 } });

  expect(shown('速度')).toBe('0.30 m/s');
  expect(shown('自己位置の確かさ')).toBe('90%');
  expect(shown('ラズパイ温度')).toBe('45.2 ℃');

  // 画面を読み込み直す（端末が覚えていた値は消え、運行管理システムから車両を読み直す）
  view.unmount();
  endSession();
  await openScreen();

  expect(shown('速度')).toBe('—');
  expect(shown('自己位置の確かさ')).toBe('—');
  expect(shown('ラズパイ温度')).toBe('—');

  // 次の定期報告が届けば、また示す
  receiveVehicleUpdate({ id: 'AGV-01', status: 'IDLE', telemetry: { speed: 0.3, locQuality: 0.9, piTemp: 45.2 } });
  expect(shown('速度')).toBe('0.30 m/s');
});
