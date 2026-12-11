// 本物の backend（src/main/server.ts。本番の app.ts と同じ組み立て）を、空いているポートで立てる。
// DB とブローカーは setupEnv.ts が環境変数で渡している
import type { AddressInfo } from 'node:net';
import { vi } from 'vitest';
import type { FakeVehicles } from './vehicles';

export interface TestBackend {
  /** 例：http://127.0.0.1:54321 */
  baseUrl: string;
  stop(): Promise<void>;
}

/** 地図が届かないとき、テストの側からもう一度送らせるまでの間 [ms] */
const RESEND_MAP_AFTER_MS = 2000;

/**
 * backend を立て、MQTT の購読が済むまで待つ。
 * 購読が済んだかは、backend がつないだ直後に送る「使う地図」（agv/config/map）が届いたことで確かめる
 * （backend は購読を頼んでから地図を送るので、地図が届いたら購読は済んでいる）。
 * backend は、地図を送る前の DB の読み取りに失敗すると、記録だけして地図を送らない（map/application/distributeActiveMap.ts）。
 * そのときに待ち続けないよう、届かなければ、つながっている backend の MQTT の接続から同じ送り方でもう一度送らせる
 * （つながっていれば購読はもう頼んであるので、これが届いても購読は済んでいる。backend の動きは変えない）
 */
export async function startTestBackend(vehicles: FakeVehicles): Promise<TestBackend> {
  const { startBackend, stopBackend } = await import('../../src/main/server');
  const { mqttClient } = await import('../../src/shared/config/mqtt');
  const { map } = await import('../../src/main/map');
  const { httpServer, ready } = startBackend();
  try {
    await ready;
    await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
    let lastSentAt = Date.now();
    await vi.waitFor(
      async () => {
        if (vehicles.maps.some((m) => !m.retained)) return;
        if (mqttClient.connected && Date.now() - lastSentAt >= RESEND_MAP_AFTER_MS) {
          lastSentAt = Date.now();
          await map.publishFromSettings();
        }
        throw new Error(`backend が MQTT につながっていません（backend の MQTT の接続: ${mqttClient.connected ? 'つながっている' : 'つながっていない'}。地図が届いていません）`);
      },
      { timeout: 15000, interval: 50 },
    );
  } catch (e) {
    // 立ち上がりきらなかったときも、MQTT の再接続・タイマー・HTTP を残さない
    await stopBackend();
    throw e;
  }
  const { port } = httpServer.address() as AddressInfo;

  return {
    baseUrl: `http://127.0.0.1:${port}`,
    stop: stopBackend,
  };
}
