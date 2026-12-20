// spec/safety/emergency-stop.feature の SAFETY-020・021・030・031・055・056 のうち、端末の側で示すところ。
// 異常のお知らせ帯（AlertBanner）・車両の詳細（DrawerHost）・解除の小窓（ModalHost）・知らせ（Toasts）を一緒に描き、
// 運行管理システムからの知らせ（Socket.IO の vehicle:update）を、端末が受け取ったときと同じ処理に通して確かめる。
// 運行管理システムが解除待ちの緊急停止を覚える・忘れるところは、運行管理システムのシナリオのテスト
// （backend/test/scenarios/safety/emergency.test.ts の SAFETY-020・031・055、fleet-monitoring/vehicle-status.test.ts の SAFETY-021）が確かめる
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { api } from '../shared/api/api';
import { socket, type SocketAck } from '../shared/api/socket';
import { S, endSession, openVehicle, startSession, veh } from '../shared/store/store';
import { DrawerHost } from '../features/fleet-monitoring/Drawer';
import { ModalHost } from './Modals';
import { AlertBanner, Toasts } from './Shell';

const AGV01 = { id: 'AGV-01', name: '1号機', status: 'IDLE', batteryLevel: 80, currentX: 0, currentY: 0, currentTheta: 0, currentMapId: null, lastHeartbeat: null };
const RECOVERABLE = '原因がなくなると自動で戻ります';
const NEEDS_CLEAR = '解除の操作が必要';
const CHECK = '車両の周りに人や障害物がないことを確認しました';

beforeEach(() => {
  (socket as { connected: boolean }).connected = true;
  // 運行管理システムの API：車両の一覧には AGV-01（待機中）だけがある。ほかは空。読み込みの途中で止まらないものだけ返す
  vi.spyOn(api, 'get').mockImplementation(((url: string) => {
    if (url === '/vehicles') return Promise.resolve({ data: [AGV01] });
    if (url === '/tasks' || url === '/logs') return Promise.resolve({ data: [] });
    if (url === '/settings') return Promise.resolve({ data: { ops: {} } });
    return new Promise(() => {});
  }) as typeof api.get);
});

afterEach(() => {
  vi.restoreAllMocks();
  (socket as { connected: boolean }).connected = false;
  endSession();
  S.toasts = [];
});

/** ログインして、車両の一覧を読み終えるまで待つ */
async function login(username: string, role: 'OPERATOR' | 'VIEWER') {
  await act(async () => {
    startSession({ username, role }, () => {});
    await vi.waitFor(() => expect(veh('AGV-01')).toBeDefined());
  });
  expect(veh('AGV-01')?.status).toBe('IDLE');
}

/** 運行管理システムから、AGV-01 の緊急停止の知らせ（vehicle:update）が届く */
function errorArrives(code: string | null, reason = '理由') {
  act(() => {
    for (const fn of socket.listeners('vehicle:update')) fn({ id: 'AGV-01', status: 'ERROR', emergencyReason: reason, emergencyCode: code, emergencySource: null });
  });
}

function renderScreen() {
  render(
    <>
      <AlertBanner />
      <DrawerHost />
      <ModalHost />
      <Toasts />
    </>,
  );
  act(() => openVehicle('AGV-01'));
}

const drawer = () => screen.getByRole('complementary');
const clearButtons = () => screen.queryAllByRole('button', { name: /解除…$/ });

test.each([
  ['自己位置を見失った', 'LOCALIZATION_LOST'],
  ['障害物で進めない', 'BLOCKED'],
  ['超音波のセンサーで止まった', 'US_STOP'],
  ['自律走行PC からの走行の指令が途切れた', 'COMM_LOST'],
  ['周りを測るセンサーの故障', 'LIDAR_FAIL'],
  ['向きを測るセンサーの異常', 'IMU_FAIL'],
  ['車体の出力回路の異常', 'PCA_FAIL'],
  ['車体の制御装置と通信できない', 'ESP32_LOST'],
])('SAFETY-020 原因が %s（%s）の緊急停止が届いたら、「原因がなくなると自動で戻ります」と示し、画面からは解除できない', async (_label, code) => {
  await login('tanaka', 'OPERATOR');
  renderScreen();
  errorArrives(code);

  expect(veh('AGV-01')?.status).toBe('ERROR');
  expect(screen.getByText(RECOVERABLE)).toBeInTheDocument(); // 異常のお知らせ帯
  expect(within(drawer()).getByText(new RegExp(RECOVERABLE))).toBeInTheDocument(); // 車両の詳細
  expect(screen.queryByText(NEEDS_CLEAR)).not.toBeInTheDocument();
  expect(clearButtons()).toEqual([]);
});

test.each([
  ['Web からの緊急停止', 'WEB_ESTOP'],
  ['原因が分からない（原因が付いていない）', null],
])('SAFETY-020 原因が %s の緊急停止が届いたら、「解除の操作が必要」と示し、画面から解除できる', async (_label, code) => {
  await login('tanaka', 'OPERATOR');
  renderScreen();
  errorArrives(code);

  expect(veh('AGV-01')?.status).toBe('ERROR');
  expect(screen.getByText(NEEDS_CLEAR)).toBeInTheDocument(); // 異常のお知らせ帯
  expect(within(drawer()).getByText(new RegExp(NEEDS_CLEAR))).toBeInTheDocument(); // 車両の詳細
  expect(screen.queryByText(RECOVERABLE)).not.toBeInTheDocument();
  expect(clearButtons().map((b) => b.textContent)).toEqual(['解除…', '安全を確認して解除…']);
});

test('SAFETY-021 理由の付いていない緊急停止（運行管理システムが理由を「障害物接近による緊急制動」にした知らせ）が届いたら、その理由を示す', async () => {
  await login('tanaka', 'OPERATOR');
  renderScreen();
  errorArrives('BLOCKED', '障害物接近による緊急制動');

  expect(veh('AGV-01')?.status).toBe('ERROR');
  expect(screen.getByText(/— 障害物接近による緊急制動/)).toBeInTheDocument(); // 異常のお知らせ帯
  expect(within(drawer()).getByText('障害物接近による緊急制動')).toBeInTheDocument(); // 車両の詳細
});

test('SAFETY-030 車両の周りの安全を確かめたと示さなければ、「解除する」を押しても何も送らず、異常停止中のままにする', async () => {
  const emit = vi.spyOn(socket, 'emit');
  await login('tanaka', 'OPERATOR');
  renderScreen();
  errorArrives('WEB_ESTOP');

  fireEvent.click(screen.getByRole('button', { name: '解除…' }));
  const dialog = screen.getByRole('dialog');
  expect(within(dialog).getByText('1号機 の緊急状態を解除')).toBeInTheDocument();
  expect(within(dialog).getByRole('checkbox', { name: CHECK })).not.toBeChecked();
  const ok = within(dialog).getByRole('button', { name: '解除する' });
  expect(ok).toBeDisabled();
  fireEvent.click(ok);

  expect(emit).not.toHaveBeenCalled();
  expect(screen.getByRole('dialog')).toBeInTheDocument();
  expect(veh('AGV-01')?.status).toBe('ERROR');
});

test('SAFETY-055 車両の周りの安全を確かめたと示して解除すると、解除を運行管理システムに送り、「1号機 を解除しました」と知らせる', async () => {
  const emit = vi.spyOn(socket, 'emit').mockImplementation(((_event: string, _data: unknown, cb: (res: SocketAck) => void) => {
    cb({ ok: true });
    return socket;
  }) as typeof socket.emit);
  await login('tanaka', 'OPERATOR');
  renderScreen();
  errorArrives('WEB_ESTOP');

  fireEvent.click(within(drawer()).getByRole('button', { name: '安全を確認して解除…' }));
  const dialog = screen.getByRole('dialog');
  fireEvent.click(within(dialog).getByRole('checkbox', { name: CHECK }));
  await act(async () => fireEvent.click(within(dialog).getByRole('button', { name: '解除する' })));

  expect(emit).toHaveBeenCalledWith('acknowledge_emergency', { vehicleId: 'AGV-01' }, expect.any(Function));
  expect(screen.getByText('1号機 を解除しました')).toBeInTheDocument();
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

  // 運行管理システムが待機中にしたと知らせてきたら、異常の表示を消す
  act(() => {
    for (const fn of socket.listeners('vehicle:update')) fn({ id: 'AGV-01', status: 'IDLE', emergencyReason: null });
  });
  expect(veh('AGV-01')?.status).toBe('IDLE');
  expect(screen.queryByText(NEEDS_CLEAR)).not.toBeInTheDocument();
});

test('SAFETY-056 閲覧者には、Web からの緊急停止で異常停止中の車両を解除する手段を示さない', async () => {
  await login('sato', 'VIEWER');
  renderScreen();
  errorArrives('WEB_ESTOP');

  expect(screen.getByText(NEEDS_CLEAR)).toBeInTheDocument(); // 異常は示す
  expect(clearButtons()).toEqual([]); // 異常のお知らせ帯の「解除…」も、車両の詳細の「安全を確認して解除…」も出さない
});
