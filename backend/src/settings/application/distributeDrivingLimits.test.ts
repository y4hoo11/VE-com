// 走行の設定（最高速度・障害物の距離）を全車両に送るユースケースの単体テスト（SETTINGS-064・108）
import { describe, expect, test } from 'vitest';
import type { DrivingLimits, StoredSettings } from '@ve-con/domain';
import { makeDistributeDrivingLimits } from './distributeDrivingLimits';
import type { SettingsStore } from './ports';

function setup(read: () => Promise<StoredSettings>) {
  const sent: DrivingLimits[] = [];
  const errors: unknown[] = [];
  const store = { readStored: read } as unknown as SettingsStore;
  const distribute = makeDistributeDrivingLimits({
    store,
    publisher: { publish: (l) => sent.push(l) },
    logger: { info: () => {}, warn: () => {}, error: (e) => errors.push(e) },
  });
  return { distribute, sent, errors };
}

describe('走行の設定を送る', () => {
  test('最高速度・障害物の距離が変わったときだけ送り、ほかの項目では送らない', () => {
    const { distribute, sent } = setup(async () => ({}));
    distribute.publishIfChanged('battWarn', { battWarn: '35' });
    distribute.publishIfChanged('maxSpeed', { maxSpeed: '0.30' });
    distribute.publishIfChanged('obstacle', { maxSpeed: '0.30', obstacle: '0.60' });
    expect(sent).toEqual([
      { maxSpeed: 0.3, obstacleDistance: 0.45 },
      { maxSpeed: 0.3, obstacleDistance: 0.6 },
    ]);
  });

  test('つながったときは今の設定を読んで送る（読めなければ送らずに記録する）', async () => {
    const ok = setup(async () => ({ maxSpeed: '0.25' }));
    await ok.distribute.publishFromSettings();
    expect(ok.sent).toEqual([{ maxSpeed: 0.25, obstacleDistance: 0.45 }]);

    const ng = setup(async () => Promise.reject(new Error('DB')));
    await ng.distribute.publishFromSettings();
    expect(ng.sent).toEqual([]);
    expect(ng.errors).toHaveLength(1);
  });

  test('設定を読んでいる間に変更が届いて送ったら、読み終わった古い値は送らない（retain を古い値で上書きしない）', async () => {
    let finishRead!: (s: StoredSettings) => void;
    const { distribute, sent } = setup(() => new Promise((r) => (finishRead = r)));
    const reading = distribute.publishFromSettings();
    distribute.publishIfChanged('maxSpeed', { maxSpeed: '0.30' });
    finishRead({ maxSpeed: '0.40' });
    await reading;
    expect(sent).toEqual([{ maxSpeed: 0.3, obstacleDistance: 0.45 }]);
  });
});
