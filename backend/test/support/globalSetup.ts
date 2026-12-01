// Vitest の globalSetup（test:db と test:scenarios で使う。docs/architecture.md の 16章）
// テストのたびに、使い捨ての PostgreSQL と Mosquitto を Testcontainers で立て、DB をいまの形（prisma migrate deploy）にする。
// 接続先は provide で worker に渡す（setupEnv.ts が環境変数に入れる）。開発用の DB と backend/.env は使わない
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PostgreSqlContainer } from '@testcontainers/postgresql';
import { GenericContainer, Wait } from 'testcontainers';
import type { TestProject } from 'vitest/node';

const BACKEND_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

// 匿名の接続を許す（テストのブローカーだけ。本番の mosquitto.conf とは別）
const MOSQUITTO_CONF = 'listener 1883\nallow_anonymous true\npersistence false\n';

export default async function setup(project: TestProject) {
  const started = Date.now();
  // 片方だけ立って失敗したときも、立ったほうを止めてから失敗にする（Testcontainers の Ryuk を止めた環境でも残らないように）
  const results = await Promise.allSettled([
    new PostgreSqlContainer('postgres:15-alpine')
      .withDatabase('ve_test')
      .withUsername('test')
      .withPassword('test')
      // 使い捨てなので、ディスクへの書き込みを待たない（速くするため）
      .withCommand(['postgres', '-c', 'fsync=off', '-c', 'synchronous_commit=off', '-c', 'full_page_writes=off'])
      .start(),
    new GenericContainer('eclipse-mosquitto:2')
      .withCopyContentToContainer([{ content: MOSQUITTO_CONF, target: '/mosquitto/config/mosquitto.conf' }])
      .withExposedPorts(1883)
      .withWaitStrategy(Wait.forLogMessage(/mosquitto version .* running/))
      .start(),
  ]);
  const stopAll = () => Promise.allSettled(results.map((r) => (r.status === 'fulfilled' ? r.value.stop() : undefined)));
  const failed = results.find((r): r is PromiseRejectedResult => r.status === 'rejected');
  if (failed) {
    await stopAll();
    throw failed.reason;
  }
  const [pg, broker] = results.map((r) => (r as PromiseFulfilledResult<unknown>).value) as unknown as [
    Awaited<ReturnType<PostgreSqlContainer['start']>>,
    Awaited<ReturnType<GenericContainer['start']>>,
  ];

  const databaseUrl = pg.getConnectionUri();
  const mqttUrl = `mqtt://${broker.getHost()}:${broker.getMappedPort(1883)}`;

  try {
    // DB をいまの形にする。DATABASE_URL はコンテナのものだけを渡す
    const prismaCli = createRequire(import.meta.url).resolve('prisma/build/index.js');
    const out = execFileSync(process.execPath, [prismaCli, 'migrate', 'deploy'], {
      cwd: BACKEND_DIR,
      env: { ...process.env, DATABASE_URL: databaseUrl },
      stdio: 'pipe',
    }).toString();
    // 念のため、migrate の出力にコンテナのポートが出ていることを確かめる（backend/.env の DB に流していたら止める）
    if (!out.includes(`:${pg.getPort()}`)) {
      throw new Error(`prisma migrate deploy がテスト用の DB 以外を指しています:\n${out}`);
    }
  } catch (e) {
    await stopAll();
    throw e;
  }

  project.provide('testDatabaseUrl', databaseUrl);
  project.provide('testMqttUrl', mqttUrl);
  console.log(`[テストの準備] PostgreSQL と Mosquitto を立てた（${((Date.now() - started) / 1000).toFixed(1)} 秒）`);

  return async () => {
    await stopAll();
  };
}

declare module 'vitest' {
  export interface ProvidedContext {
    testDatabaseUrl: string;
    testMqttUrl: string;
  }
}
