// spec/remote-operation/manual-drive.feature のうち、手動操縦を断られたときに端末の側が示す文（REMOTE-021・023）。
// 運行管理システムが断ること（断る理由・何も送らないこと）は、運行管理システムのシナリオのテスト（manual-drive.test.ts）が確かめる
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, expect, test, vi } from 'vitest';
import type { Role, Vehicle } from '../../shared/store/data';
import { S } from '../../shared/store/store';
import { VehicleDetail } from './VehicleDetail';

// 運行管理システムへの命令は送らず、返事だけを決める
const emitWithAck = vi.hoisted(() => vi.fn());
vi.mock('../../shared/api/socket', async (importOriginal) => ({ ...(await importOriginal<object>()), emitWithAck }));

afterEach(() => {
  Object.assign(S, { vehicles: [], toasts: [], user: { id: '', name: '', role: 'VIEWER' } });
  emitWithAck.mockReset();
});

// 待機中の AGV-01
const AGV01: Vehicle = {
  id: 'AGV-01',
  name: '1号機',
  x: 0,
  y: 0,
  theta: 0,
  status: 'IDLE',
  battery: 80,
  speed: null,
  loc: null,
  piTemp: null,
  esp32: null,
  lidarHz: null,
  vbat: null,
  scan8: null,
  usFront: null,
  sensorAt: 0,
  online: true,
  mapId: null,
  paused: false,
  wait: 0,
  taskId: null,
  phase: null,
  route: [],
  routeTotal: 0,
  goal: null,
  mode: 'IDLE',
  rosMode: null,
  note: null,
  err: null,
  prevStatus: 'IDLE',
  camera: '',
  camera2: '',
  lastHb: 0,
};

const openVehicle = (name: string, role: Role) => {
  S.vehicles = [AGV01];
  S.user = { id: `u-${name}`, name, role };
  return render(
    <MemoryRouter initialEntries={['/vehicles/AGV-01']}>
      <Routes>
        <Route path="/vehicles/:id" element={<VehicleDetail />} />
      </Routes>
    </MemoryRouter>,
  );
};

test('REMOTE-021 ほかの人が操縦中で断られたら、「手動操縦を始められません: tanaka さんが操縦中です」と示す', async () => {
  emitWithAck.mockResolvedValue({ ok: false, error: 'tanaka さんが操縦中です' });
  openVehicle('suzuki', 'OPERATOR');

  fireEvent.click(screen.getByRole('button', { name: '▶ 操縦を始める' }));

  await waitFor(() => expect(S.toasts.map((t) => t.msg)).toEqual(['手動操縦を始められません: tanaka さんが操縦中です']));
  expect(emitWithAck).toHaveBeenCalledWith('manual_drive_start', { vehicleId: 'AGV-01' });
  // 断られたので、操縦は始まらない
  expect(screen.getByRole('button', { name: '▶ 操縦を始める' })).toBeInTheDocument();
});

test('REMOTE-023 閲覧者が車両を見ているあいだ、「閲覧のみの権限では操縦できません。」と示し、操縦を始める操作を示さない', () => {
  openVehicle('yamada', 'VIEWER');

  expect(screen.getByText('閲覧のみの権限では操縦できません。')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: /操縦を始める/ })).toBeNull();
  expect(emitWithAck).not.toHaveBeenCalledWith('manual_drive_start', expect.anything());
});
