// spec/fleet-monitoring/vehicle-management.feature の FLEET-068 のうち、端末の側で知らせるところ。
// 待機中にすること・記録・開いているすべての画面への知らせは、運行管理システムのシナリオのテスト（backend/test/scenarios/fleet-monitoring/vehicles-api.test.ts）
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { api } from '../api/api';
import { S, setTestOnline } from './store';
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

test('FLEET-068 通信断の車両を手でつながっている扱いにできたら、「【テスト】1号機 をオンラインにしました」と知らせる', async () => {
  S.vehicles = [{ id: 'AGV-01', name: '1号機' } as Vehicle];
  const post = vi.spyOn(api, 'post').mockResolvedValue({ data: {} });

  await setTestOnline('AGV-01', true);

  expect(post).toHaveBeenCalledWith('/vehicles/AGV-01/test-online', { online: true });
  expect(S.toasts.map((t) => t.msg)).toEqual(['【テスト】1号機 をオンラインにしました']);
});
