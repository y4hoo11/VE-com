// spec/fleet-monitoring/vehicle-management.feature のうち、端末の側（設定の「車両」）が決めること（FLEET-102・109）。
// 運行管理システムが断ることは、運行管理システムのシナリオのテスト（FLEET-063・069）が確かめる
import { render, screen, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, expect, test } from 'vitest';
import type { Role, Vehicle } from '../../shared/store/data';
import { S } from '../../shared/store/store';
import { Settings } from './Settings';

afterEach(() => {
  Object.assign(S, { vehicles: [], user: { id: '', name: '', role: 'VIEWER' } });
});

const vehicle = (over: Partial<Vehicle>): Vehicle =>
  ({ id: 'AGV-01', name: '1号機', status: 'IDLE', online: true, battery: 80, camera: '', camera2: '', ...over }) as Vehicle;

const openVehicles = (role: Role) => {
  S.user = { id: 'u-1', name: 'suzuki', role };
  return render(
    <MemoryRouter initialEntries={['/settings/vehicles']}>
      <Routes>
        <Route path="/settings/:sub" element={<Settings />} />
      </Routes>
    </MemoryRouter>,
  );
};

test.each<[string, Role]>([
  ['オペレーター', 'OPERATOR'],
  ['閲覧者', 'VIEWER'],
])('FLEET-102 %s が車両の管理を見ようとしたら、「管理者のみ閲覧できます。」と示し、登録・変更・削除する操作を示さない', (_label, role) => {
  S.vehicles = [vehicle({})];
  openVehicles(role);

  expect(screen.getByText('管理者のみ閲覧できます。')).toBeTruthy();
  expect(screen.queryByRole('button', { name: /車両を登録/ })).toBeNull();
  expect(screen.queryByRole('button', { name: '編集' })).toBeNull();
  expect(screen.queryByRole('button', { name: '削除' })).toBeNull();
  expect(screen.queryByText('AGV-01')).toBeNull();
});

test('FLEET-109 異常停止中の車両は、手で切り替えられず、「異常停止中は切り替えられません」と示す', () => {
  S.vehicles = [vehicle({ status: 'ERROR' }), vehicle({ id: 'AGV-02', name: '2号機' })];
  openVehicles('ADMIN');

  const rowOf = (id: string) => screen.getByText(id).closest('tr') as HTMLElement;
  const errorToggle = within(rowOf('AGV-01')).getByRole('button', { name: /オフラインにする|オンラインにする/ }) as HTMLButtonElement;
  expect(errorToggle.disabled).toBe(true);
  expect(errorToggle.title).toBe('異常停止中は切り替えられません');

  // 異常停止中でない車両は切り替えられる
  const idleToggle = within(rowOf('AGV-02')).getByRole('button', { name: /オフラインにする|オンラインにする/ }) as HTMLButtonElement;
  expect(idleToggle.disabled).toBe(false);
});
