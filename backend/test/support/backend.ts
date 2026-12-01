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

/**
 * backend を立て、MQTT の購読が済むまで待つ。
 * 購読が済んだかは、backend がつないだ直後に送る「使う地図」（agv/config/map）が届いたことで確かめる
 * （backend は購読を頼んでから地図を送るので、地図が届いたら購読は済んでいる）
 */
export async function startTestBackend(vehicles: FakeVehicles): Promise<TestBackend> {
  const { startBackend, stopBackend } = await import('../../src/main/server');
  const { httpServer } = startBackend();
  try {
    await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
    await vi.waitFor(
      () => {
        if (!vehicles.maps.some((m) => !m.retained)) throw new Error('backend が MQTT につながっていません');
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
