// spec/fleet-monitoring/vehicle-status.feature の FLEET-036・037 と、spec/remote-operation/vehicle-commands.feature の REMOTE-072 のうち、
// 端末の側で示すところ（画面の上部の赤い帯・ヘッダーのベル）。
// 運行管理システムが送り直す・記録を残す・役割を選んで知らせを送るところは、運行管理システムのシナリオのテスト
// （backend/test/scenarios/fleet-monitoring/vehicle-status-estop-retry.test.ts・remote-operation/vehicle-command-pause.test.ts）が確かめる。
// ここでは、運行管理システムの API と Socket.IO の知らせを偽物にし、帯とベルに出る文を見る
import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { api } from '../shared/api/api';
import { socket } from '../shared/api/socket';
import { endSession, S, startSession, veh } from '../shared/store/store';
import { AlertBanner, PopoverHost } from './Shell';

const AGV_01 = {
  id: 'AGV-01',
  name: '1号機',
  status: 'RUNNING',
  batteryLevel: 90,
  currentX: 0,
  currentY: 0,
  currentTheta: 0,
  currentMapId: 'demo_map',
  lastHeartbeat: new Date().toISOString(),
  cameraUrl: null,
  camera2Url: null,
};

const notifyBefore = { ...S.notify };

beforeEach(async () => {
  vi.spyOn(api, 'get').mockImplementation((async (url: string) => {
    if (url === '/vehicles') return { data: [AGV_01] };
    if (url === '/settings') return { data: { ops: {}, values: {}, changes: {} } };
    if (url === '/me' || url.startsWith('/maps/')) throw new Error('このテストでは使わない');
    return { data: [] };
  }) as typeof api.get);
  vi.spyOn(console, 'error').mockImplementation(() => {});
  startSession({ id: 'u-admin', username: 'admin', role: 'ADMIN' }, () => {});
  await vi.waitFor(() => expect(veh('AGV-01')).toBeTruthy());
});

afterEach(() => {
  endSession();
  vi.restoreAllMocks();
  S.notify = { ...notifyBefore };
  S.popover = null;
  S.toasts = [];
});

/** 運行管理システムから Socket.IO の知らせが届く */
function receive(event: string, payload: unknown) {
  act(() => {
    for (const listener of socket.listeners(event)) listener(payload);
  });
}

/** 画面の上部の帯とベルを描く（ベルは開いておく） */
function openScreen() {
  S.popover = { kind: 'bell', x: 0, y: 0 };
  return render(
    <>
      <AlertBanner />
      <PopoverHost />
    </>,
  );
}

const bellTexts = () => Array.from(document.querySelectorAll('#popover button')).map((b) => b.textContent ?? '');

const UNDELIVERED = '車両 AGV-01 に緊急停止が届いていません';
const undeliveredNotice = { key: 'ESTOP_UNDELIVERED:AGV-01', level: 'ERROR', text: UNDELIVERED, vehicleId: 'AGV-01', always: true, at: new Date().toISOString() };

test('FLEET-036 緊急停止が届いていないと知らされたら、画面の上部に閉じるボタンの無い赤い帯で「車両 AGV-01 に緊急停止が届いていません」と出す', () => {
  openScreen();

  receive('estop:undelivered', { vehicles: [{ vehicleId: 'AGV-01', text: UNDELIVERED }] });

  const band = screen.getByRole('alert');
  expect(band.textContent).toContain(UNDELIVERED);
  expect(band.className).toContain('bg-red-600');
  // 閉じるボタンは無い（ボタンは「車両を表示」だけ）
  expect(Array.from(band.querySelectorAll('button')).map((b) => b.textContent)).toEqual(['車両を表示']);
});

test('FLEET-036 管理者のベルには、異常を受け取らない設定にしていても「車両 AGV-01 に緊急停止が届いていません」が出る', () => {
  S.notify = { INFO: true, WARN: true, ERROR: false };
  openScreen();

  receive('notice:new', undeliveredNotice);

  expect(bellTexts().some((t) => t.includes(UNDELIVERED))).toBe(true);
});

test('FLEET-036 記録が増えた知らせ（log:new）では、ベルに同じ知らせを重ねて出さない', () => {
  openScreen();

  receive('log:new', { id: '1', timestamp: new Date().toISOString(), vehicleId: 'AGV-01', level: 'ERROR', message: UNDELIVERED, details: { kind: 'NOTICE', notice: 'ESTOP_UNDELIVERED' } });
  receive('notice:new', undeliveredNotice);

  expect(bellTexts().filter((t) => t.includes(UNDELIVERED))).toHaveLength(1);
});

test('FLEET-037 緊急停止が届いたと知らされたら、画面の帯とベルの「車両 AGV-01 に緊急停止が届いていません」が消える', () => {
  openScreen();
  receive('estop:undelivered', { vehicles: [{ vehicleId: 'AGV-01', text: UNDELIVERED }] });
  receive('notice:new', undeliveredNotice);

  receive('estop:undelivered', { vehicles: [] });
  receive('notice:clear', { key: 'ESTOP_UNDELIVERED:AGV-01' });

  expect(screen.queryByRole('alert')).toBeNull();
  expect(bellTexts().some((t) => t.includes(UNDELIVERED))).toBe(false);
});

test('REMOTE-072 一時停止が 10 分続いたと知らされたら、ベルに警告として「1号機 は一時停止が 10 分続いています」を出す。警告を受け取らない設定なら出さない', () => {
  const pause = { key: 'PAUSE_TOO_LONG:AGV-01:1', level: 'WARN', text: '1号機 は一時停止が 10 分続いています', vehicleId: 'AGV-01', always: false, at: new Date().toISOString() };
  openScreen();

  receive('notice:new', pause);
  const shown = Array.from(document.querySelectorAll('#popover button')).find((b) => b.textContent?.includes(pause.text));
  expect(shown?.className).toContain('amber'); // 警告の色

  act(() => {
    S.notify = { INFO: true, WARN: false, ERROR: true };
  });
  receive('notice:clear', { key: 'nothing' }); // 描き直させる
  expect(bellTexts().some((t) => t.includes(pause.text))).toBe(false);
});
