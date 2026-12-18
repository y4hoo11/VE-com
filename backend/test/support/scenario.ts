// シナリオのテストの入口（docs/architecture.md の 16章）。テストのファイルの先頭で1回呼ぶ。
//   const world = setupScenario();
//   test('DISPATCH-031 …', async () => {
//     await givenVehicle({ id: 'A', status: VehicleStatus.RUNNING });
//     const operator = await world.api.loginAs('OPERATOR');
//     await operator.delete('/tasks/X');
//     await world.vehicles.waitForCommand('A', (c) => c.action === 'CANCEL_TASK');
//   });
// ファイルごとに backend を1つ立てる。テストごとに DB を空にし、捕まえた命令と、開発者向けの記録を忘れる。
// backend がメモリに持つ状態（docs/architecture.md の 11.1 の表）は、同じファイルのテストの間で残る
import { afterAll, afterEach, beforeAll, beforeEach, vi } from 'vitest';
import { Api, type ApiClient } from './api';
import { closeTestDb, resetDb } from './db';
import { startTestBackend, type TestBackend } from './backend';
import { FakeVehicles } from './vehicles';
import { Screen } from './screen';
import { flushCommands } from './flush';
import { releaseLocks } from './locks';
import { DevLog } from './devLog';
import { startBrokerLink, type BrokerLink } from './brokerLink';

export interface ScenarioWorld {
  /** HTTP の API を呼ぶ（loginAs で役割を選ぶ） */
  readonly api: Api;
  /** 車両の代わり（publish と、命令を捕まえる） */
  readonly vehicles: FakeVehicles;
  /** backend が書いた開発者向けの記録（このテストが始まってからの分。devLog.ts） */
  readonly devLog: DevLog;
  /** 画面の代わりに、その利用者として Socket.IO につなぐ（テストが終わると切る） */
  openScreen(user: ApiClient): Promise<Screen>;
  /**
   * backend がここまでに車両へ送った命令が、全部 vehicles に届くまで待つ（flush.ts）。
   * そのあとで commandsFor を見れば「何も送られていない」を確かめられる。印の車両とタスク（ID は flush で始まる）が DB に残る
   */
  flushCommands(operator: ApiClient): Promise<string>;
  /**
   * 運行管理システムとブローカーの接続だけを切る・つなぎ直す（brokerLink.ts）。setupScenario({ brokerLink: true }) のときだけ使える。
   * 切ったままテストが終わっても、次のテストの前につなぎ直す
   */
  readonly brokerLink: { cut(): Promise<void>; restore(): Promise<void> };
}

export interface ScenarioOptions {
  /** 運行管理システムとブローカーのあいだに門を置き、world.brokerLink で切れるようにする */
  brokerLink?: boolean;
}

export function setupScenario(options: ScenarioOptions = {}): ScenarioWorld {
  let backend: TestBackend | undefined;
  let link: BrokerLink | undefined;
  let api: Api | undefined;
  let vehicles: FakeVehicles | undefined;
  let devLog: DevLog | undefined;
  const screens: Screen[] = [];

  beforeAll(async () => {
    await resetDb();
    if (options.brokerLink) {
      link = await startBrokerLink();
      process.env.MQTT_BROKER_URL = link.url; // backend を読み込む前に入れる
    }
    vehicles = await FakeVehicles.connect();
    devLog = await DevLog.start();
    backend = await startTestBackend(vehicles);
    api = new Api(backend.baseUrl);
  });

  beforeEach(async () => {
    await resetDb();
    // 空にした DB の地点を、backend に覚え直させる（地点は backend が覚えて引く。map/application/waypointEditing.ts）
    const { map } = await import('../../src/main/map');
    await map.loadWaypoints();
    vehicles?.clear();
    devLog?.clear();
  });

  // 画面を切る（手動操縦などの、画面につながった状態を次のテストに残さない）
  afterEach(async () => {
    for (const s of screens.splice(0)) s.close();
    // 切ったままテストが落ちても、次のテストに持ち越さない
    if (link?.isCut && vehicles) await link.restore(vehicles);
    // テストが途中で落ちても、ロックを持ったトランザクションを次のテストに残さない（locks.ts）
    await releaseLocks();
  });

  afterAll(async () => {
    await backend?.stop();
    await link?.stop();
    devLog?.close();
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
    get devLog() {
      if (!devLog) throw new Error('開発者向けの記録をまだ書き始めていません（setupScenario の beforeAll の前）');
      return devLog;
    },
    async openScreen(user: ApiClient) {
      if (!backend) throw new Error('backend がまだ立っていません（setupScenario の beforeAll の前）');
      if (!user.token) throw new Error('画面としてつなぐには、loginAs でログインした利用者が要ります');
      const screen = await Screen.connect(backend.baseUrl, user.token);
      screens.push(screen);
      return screen;
    },
    flushCommands(operator: ApiClient) {
      if (!vehicles) throw new Error('ブローカーにまだつないでいません（setupScenario の beforeAll の前）');
      return flushCommands(vehicles, operator);
    },
    brokerLink: {
      cut() {
        if (!link) throw new Error('ブローカーとの接続を切るには、setupScenario({ brokerLink: true }) にします');
        return link.cut();
      },
      restore() {
        if (!link || !vehicles) throw new Error('ブローカーとの接続を切るには、setupScenario({ brokerLink: true }) にします');
        return link.restore(vehicles);
      },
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
