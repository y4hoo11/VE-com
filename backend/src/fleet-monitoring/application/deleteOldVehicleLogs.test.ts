// 古い車両の記録を消すユースケースと、その見回りの単体テスト（シナリオは spec/settings/setting-values.feature の SETTINGS-103。シナリオのテストは backend/test/scenarios/settings/setting-values.test.ts）
import { describe, expect, test, vi } from 'vitest';
import { makeDeleteOldVehicleLogs, vehicleLogsKeepFrom } from './deleteOldVehicleLogs';
import { VehicleLogCleanupWatcher } from '../inbound/vehicleLogCleanupWatcher';
import type { Logger } from './ports';

const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() } as unknown as Logger;

describe('残す記録の最初の時刻', () => {
  test('今日を含めて保存期間の日数分を残す（90 日なら、89 日前の 0 時から）', () => {
    expect(vehicleLogsKeepFrom(new Date(2026, 11, 4, 15, 30), 90)).toEqual(new Date(2026, 8, 6));
    expect(vehicleLogsKeepFrom(new Date(2026, 11, 4, 0, 0), 1)).toEqual(new Date(2026, 11, 4));
  });
});

describe('古い車両の記録を消す', () => {
  test('設定の保存期間で、残す最初の時刻より前の記録を消す', async () => {
    const deleteBefore = vi.fn(async () => 3);
    const run = makeDeleteOldVehicleLogs({ logs: { deleteBefore }, retentionDays: async () => 30, clock: { now: () => new Date(2026, 11, 4, 9) }, logger });

    expect(await run()).toEqual({ days: 30, keepFrom: new Date(2026, 10, 5), deleted: 3 });
    expect(deleteBefore).toHaveBeenCalledWith(new Date(2026, 10, 5));
  });
});

describe('古い車両の記録を消す見回り', () => {
  test('同じ日には1回だけ消し、日付が替わったらまた消す。消せなかった日は、次の見回りでやり直す', async () => {
    let now = new Date(2026, 11, 4, 23, 58);
    const deleteOld = vi.fn().mockRejectedValueOnce(new Error('DB が止まっている')).mockResolvedValue({ days: 90, keepFrom: new Date(), deleted: 0 });
    const watcher = new VehicleLogCleanupWatcher(deleteOld, () => now);

    await watcher.check(); // 失敗
    await watcher.check(); // やり直して消す
    await watcher.check(); // 同じ日なので消さない
    now = new Date(2026, 11, 5, 0, 1);
    await watcher.check(); // 日付が替わったので消す

    expect(deleteOld).toHaveBeenCalledTimes(3);
  });
});
