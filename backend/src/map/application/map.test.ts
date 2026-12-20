// 地図の application の単体テスト（ポートを偽物にして、主な分かれ道だけ）
import { expect, test } from 'vitest';
import type { LogEntry } from '../../shared/application/logger';
import { makeDistributeActiveMap } from './distributeActiveMap';
import { makeWaypointQueries } from './waypointQueries';

function setup(activeMapId: () => Promise<string>) {
  const sent: string[] = [];
  const errors: string[] = [];
  const notices: string[] = [];
  const logger = { info: () => {}, warn: () => {}, error: (e: LogEntry) => errors.push(e.event) };
  const distribute = makeDistributeActiveMap({ setting: { activeMapId }, publisher: { publish: (id) => sent.push(id) }, logger, notices: { activeMapNotSent: () => notices.push('activeMapNotSent') } });
  return { distribute, sent, errors, notices };
}

test('正しい名前の地図だけを配る', () => {
  const { distribute, sent, errors } = setup(async () => 'demo_map');
  distribute.publish('warehouse_a');
  distribute.publish('bad/name');
  expect(sent).toEqual(['warehouse_a']);
  expect(errors).toHaveLength(1);
});

test('今の設定の地図を配る。読めなければ配らず、記録を残して管理者に知らせる（MAP-032）', async () => {
  const ok = setup(async () => 'demo_map');
  await ok.distribute.publishFromSettings();
  expect(ok.sent).toEqual(['demo_map']);
  expect(ok.notices).toEqual([]);
  const ng = setup(async () => {
    throw new Error('db down');
  });
  await ng.distribute.publishFromSettings();
  expect(ng.sent).toEqual([]);
  expect(ng.errors).toEqual(['MAP_READ_FAILED']);
  expect(ng.notices).toEqual(['activeMapNotSent']);
});

test('地点は今の地図の一覧から名前か別名で引く', () => {
  const q = makeWaypointQueries({ list: (mapId) => (mapId === 'm' ? [{ name: 'Dock-A', x: 1, y: 2, thetaDeg: 0, aliases: ['A'], charger: false }] : []) });
  expect(q.find('m', 'a')).toMatchObject({ x: 1, y: 2 });
  expect(q.find('other', 'Dock-A')).toBeNull();
});
