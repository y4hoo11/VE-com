// spec/fleet-monitoring/vehicle-management.feature の FLEET-064 のうち、端末の側で知らせるところ。
// 保存と、開いているすべての画面への知らせは、運行管理システムのシナリオのテスト（backend/test/scenarios/fleet-monitoring/vehicle-management.test.ts）
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { api } from '../api/api';
import { S, saveVehicle } from './store';
import type { Vehicle } from './data';

// 知らせは 4 秒後に消える（setTimeout）。テストのあとに残らないよう、偽の時計で走らせて片付ける
beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.runOnlyPendingTimers();
  vi.useRealTimers();
  vi.restoreAllMocks();
  S.vehicles = [];
  S.toasts = [];
});

test('FLEET-064 表示名を変えて保存できたら、「北棟1号機 を保存しました」と知らせる', async () => {
  S.vehicles = [{ id: 'AGV-01', name: '1号機', camera: '', camera2: '' } as Vehicle];
  const patch = vi.spyOn(api, 'patch').mockResolvedValue({ data: {} });

  await saveVehicle({ id: 'AGV-01', name: '北棟1号機', cameraUrl: '', camera2Url: '' }, false);

  expect(patch).toHaveBeenCalledWith('/vehicles/AGV-01', expect.objectContaining({ name: '北棟1号機' }));
  expect(S.toasts.map((t) => t.msg)).toEqual(['北棟1号機 を保存しました']);
  // 保存した端末の表示名は、運行管理システムからの知らせを待たずに変わる
  expect(S.vehicles[0].name).toBe('北棟1号機');
});
