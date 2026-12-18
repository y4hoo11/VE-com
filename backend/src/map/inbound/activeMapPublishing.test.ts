// MQTT につながるたびに使用する地図を送る（spec/map/active-map.feature の MAP-001）。
// シナリオのテスト（test/scenarios/map/active-map.test.ts）は、起動したときと、ブローカーに切られてつながり直したときを確かめる。
// ここでは、start したときにまだつながっていない場合と、何度つながり直しても毎回送ることを、偽の接続で確かめる
import { EventEmitter } from 'node:events';
import { expect, test } from 'vitest';
import { startActiveMapPublishing, type MqttConnection } from './activeMapPublishing';
import type { DistributeActiveMap } from '../application/distributeActiveMap';

class FakeConnection extends EventEmitter implements MqttConnection {
  constructor(public connected: boolean) {
    super();
  }
  /** ブローカーにつながった（つながり直した）ことにする */
  connect() {
    this.connected = true;
    this.emit('connect');
  }
}

function setup(connected: boolean) {
  const connection = new FakeConnection(connected);
  let sent = 0;
  const distribute = {
    publish: () => {},
    publishFromSettings: async () => {
      sent += 1;
    },
  } satisfies DistributeActiveMap;
  startActiveMapPublishing(connection, distribute);
  return { connection, sent: () => sent };
}

test('MAP-001 起動したときにもうつながっていれば、すぐに使用する地図を送る', () => {
  const { sent } = setup(true);
  expect(sent()).toBe(1);
});

test('MAP-001 起動したときにまだつながっていなければ、つながったときに送る', () => {
  const { connection, sent } = setup(false);
  expect(sent()).toBe(0);
  connection.connect();
  expect(sent()).toBe(1);
});

test('MAP-001 通信網が切れて、つながり直すたびに、使用する地図を送り直す', () => {
  const { connection, sent } = setup(true);
  connection.connected = false;
  connection.connect();
  connection.connected = false;
  connection.connect();
  expect(sent()).toBe(3);
});
