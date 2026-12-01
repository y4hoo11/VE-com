// シナリオのテストの入口（docs/architecture.md の 16章）。テストのファイルの先頭で1回呼ぶ。
//   const world = setupScenario();
//   test('DISPATCH-031 …', async () => {
//     await givenVehicle({ id: 'A', status: VehicleStatus.RUNNING });
//     const operator = await world.api.loginAs('OPERATOR');
//     await operator.delete('/tasks/X');
//     await world.vehicles.waitForCommand('A', (c) => c.action === 'CANCEL_TASK');
//   });
// ファイルごとに backend を1つ立てる。テストごとに DB を空にし、捕まえた命令を忘れる。
// backend がメモリに持つ状態（docs/architecture.md の 11.1 の表）は、同じファイルのテストの間で残る
import { afterAll, beforeAll, beforeEach, vi } from 'vitest';
import { Api } from './api';
import { closeTestDb, resetDb } from './db';
import { startTestBackend, type TestBackend } from './backend';
import { FakeVehicles } from './vehicles';

export interface ScenarioWorld {
  /** HTTP の API を呼ぶ（loginAs で役割を選ぶ） */
  readonly api: Api;
  /** 車両の代わり（publish と、命令を捕まえる） */
  readonly vehicles: FakeVehicles;
}

export function setupScenario(): ScenarioWorld {
  let backend: TestBackend | undefined;
  let api: Api | undefined;
  let vehicles: FakeVehicles | undefined;

  beforeAll(async () => {
    await resetDb();
    vehicles = await FakeVehicles.connect();
    backend = await startTestBackend(vehicles);
    api = new Api(backend.baseUrl);
  });

  beforeEach(async () => {
    await resetDb();
    vehicles?.clear();
  });

  afterAll(async () => {
    await backend?.stop();
    await vehicles?.close();
    await closeTestDb();
  });

  return {
    get api() {
      if (!api) throw new Error('backend がまだ立っていません（setupScenario の beforeAll の前）');
      return api;
    },
    get vehicles() {
      if (!vehicles) throw new Error('ブローカーにまだつないでいません（setupScenario の beforeAll の前）');
      return vehicles;
    },
  };
}

/**
 * 条件がそろうまで待つ（backend が MQTT のメッセージを処理し終わるのを待つときなど）。中で expect を使ってよい。
 *   await eventually(async () => expect((await testDb().vehicle.findUnique(...))?.status).toBe('IDLE'));
 */
export function eventually<T>(check: () => T | Promise<T>, timeout = 5000): Promise<T> {
  return vi.waitFor(check, { timeout, interval: 20 });
}
