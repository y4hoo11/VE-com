// spec/remote-operation/manual-drive.feature のうち、端末の側（車両詳細の「手動操縦」）が決めること（REMOTE-040・062・065）。
// 運行管理システムが返す文・残す記録は、運行管理システムのテスト（backend の remote-operation/inbound/presenters.test.ts）が確かめる
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { Vehicle } from '../../shared/store/data';
import { emit, manualDrive, manualDriveEnd, manualDriveStart, S } from '../../shared/store/store';
import { DRIVE_SEND_MS } from './manualDriveSpeed';
import { ManualDrive } from './VehicleDetail';

// 運行管理システムへの送信だけを偽物にする（画面が何をいつ送るかを数える）
vi.mock('../../shared/store/store', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../shared/store/store')>();
  return {
    ...real,
    manualDrive: vi.fn(async () => ({ ok: true })),
    manualDriveStart: vi.fn(async () => ({ ok: true })),
    manualDriveEnd: vi.fn(async () => ({ ok: true })),
  };
});

const vehicle = (over: Partial<Vehicle> = {}): Vehicle =>
  ({ id: 'AGV-01', name: '1号機', status: 'IDLE', online: true, battery: 80, taskId: null, mode: 'IDLE', err: null, camera: '', camera2: '', ...over }) as Vehicle;

beforeEach(() => {
  vi.useFakeTimers();
  vi.mocked(manualDrive).mockReset().mockResolvedValue({ ok: true });
  vi.mocked(manualDriveStart).mockClear();
  vi.mocked(manualDriveEnd).mockClear();
  S.user = { id: 'u-1', name: 'tanaka', role: 'OPERATOR' };
  S.vehicles = [vehicle()];
  S.toasts = [];
});

afterEach(() => {
  vi.useRealTimers();
  Object.assign(S, { vehicles: [], toasts: [], user: { id: '', name: '', role: 'VIEWER' } });
});

// 車両詳細の「手動操縦」を描き、「操縦を始める」を押して、前へ進む操作（W キー）を続ける
async function driveForward() {
  render(<ManualDrive v={S.vehicles[0]} />);
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: /操縦を始める/ }));
  });
  expect(manualDriveStart).toHaveBeenCalledWith('AGV-01');
  act(() => {
    fireEvent.keyDown(document.body, { code: 'KeyW' });
  });
  await act(async () => {
    vi.advanceTimersByTime(DRIVE_SEND_MS * 3);
  });
  expect(manualDrive).toHaveBeenCalledWith('AGV-01', 0.08, 0);
}

const speedCalls = () => vi.mocked(manualDrive).mock.calls.filter(([, l, a]) => l !== 0 || a !== 0);
const stopCalls = () => vi.mocked(manualDrive).mock.calls.filter(([, l, a]) => l === 0 && a === 0);

test('REMOTE-040 端末の側で、オペレーターが前へ進む操作をやめたら、止まる指示を1回だけ送る（操縦は続く）', async () => {
  await driveForward();

  act(() => {
    fireEvent.keyUp(document.body, { code: 'KeyW' });
  });
  await act(async () => {
    vi.advanceTimersByTime(DRIVE_SEND_MS * 5);
  });

  // 止まる指示（前へ 0 m/s・回転 0 rad/s）が1回だけ送られる
  expect(stopCalls()).toEqual([['AGV-01', 0, 0]]);
  // 操縦は続く（終わりの知らせを送らないので、運行管理システムの記録も増えない）
  expect(manualDriveEnd).not.toHaveBeenCalled();
  expect(screen.getByRole('button', { name: /操縦をやめる/ })).toBeInTheDocument();
});

test('REMOTE-062 車両との通信網につながっていないと返されたら、端末の側で「手動操縦を止めました: …」と示し、操縦を終える', async () => {
  const notDelivered = '車両との通信網につながっていないため、操縦の命令が車両に届いていません';
  vi.mocked(manualDrive).mockResolvedValue({ ok: false, error: notDelivered });

  await driveForward();

  expect(S.toasts.map((t) => t.msg)).toContain(`手動操縦を止めました: ${notDelivered}`);
  // 操縦を終える知らせを1回送る（運行管理システムが「手動操縦を終了しました（操作: tanaka）」を記録する）
  expect(manualDriveEnd).toHaveBeenCalledTimes(1);
  expect(manualDriveEnd).toHaveBeenCalledWith('AGV-01');
  expect(screen.getByRole('button', { name: /操縦を始める/ })).toBeInTheDocument();
});

test.each<[string, Partial<Vehicle>, string]>([
  ['通信断', { online: false }, '通信断の車両は操縦できません'],
  [
    '異常停止中（車両が、原因の分からない異常停止を知らせた）',
    { status: 'ERROR', err: null },
    '異常停止中は操縦できません（先に緊急状態を解除してください）',
  ],
])('REMOTE-065 端末の側で、操縦中の車両が通信断・異常停止中になったら、速さの指示を送るのをやめ、操縦する人に理由を示す（%s）', async (_state, change, shown) => {
  await driveForward();
  const speedsBefore = speedCalls().length;

  // AGV-01 が <状態> だと、端末に届く
  act(() => {
    Object.assign(S.vehicles[0], change);
    emit();
  });
  await act(async () => {
    vi.advanceTimersByTime(DRIVE_SEND_MS * 5);
  });

  // 速さの指示は送られなくなる（W キーは押したまま）
  expect(speedCalls().length).toBe(speedsBefore);
  // 理由を示す
  expect(screen.getByText(shown)).toBeInTheDocument();
  // <状態> のあいだは、始め直せない
  const start = screen.getByRole('button', { name: /操縦を始める/ }) as HTMLButtonElement;
  expect(start.disabled).toBe(true);
  vi.mocked(manualDriveStart).mockClear();
  await act(async () => {
    fireEvent.click(start);
  });
  expect(manualDriveStart).not.toHaveBeenCalled();

  // 車両が戻っても、始める操作をするまで速さは送らない（W キーを押したままでも）
  act(() => {
    Object.assign(S.vehicles[0], { online: true, status: 'IDLE', err: null });
    emit();
  });
  act(() => {
    fireEvent.keyDown(document.body, { code: 'KeyW' });
  });
  await act(async () => {
    vi.advanceTimersByTime(DRIVE_SEND_MS * 5);
  });
  expect(speedCalls().length).toBe(speedsBefore);
  expect(screen.getByRole('button', { name: /操縦を始める/ })).toBeInTheDocument();
});

test('（REMOTE-065 の続き）端末の側で、「操縦を始める」の返事を待つ間に車両が通信断になったら、操縦を始めず、終わりを知らせる', async () => {
  // 返事を待つ間に車両が通信断になる
  vi.mocked(manualDriveStart).mockImplementationOnce(async () => {
    S.vehicles[0].online = false;
    return { ok: true };
  });
  render(<ManualDrive v={S.vehicles[0]} />);
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: /操縦を始める/ }));
  });
  act(() => {
    fireEvent.keyDown(document.body, { code: 'KeyW' });
  });
  await act(async () => {
    vi.advanceTimersByTime(DRIVE_SEND_MS * 5);
  });

  expect(manualDrive).not.toHaveBeenCalled();
  // 運行管理システムに残った「開始」の記録を、終わりの知らせで閉じる
  expect(manualDriveEnd).toHaveBeenCalledTimes(1);
});
