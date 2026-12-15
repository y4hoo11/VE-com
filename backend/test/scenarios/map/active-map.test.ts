// spec/map/active-map.feature のシナリオのテスト（地点のファイルが無い地図）。外の窓口（HTTP の API・DB）だけを通す（docs/architecture.md の 16.1）。
// 地点のファイルは、test/support/setupEnv.ts がこのテストのファイルのために写した一時フォルダー（WAYPOINTS_DIR）にある。
// 「demo_map のための地点のファイルは無い」は、その一時フォルダーから demo_map のためのファイルを外して作る（共通の waypoints.yaml は残す）。
//
// 書いていないもの：
//   - MAP-041（地点を示さず、見る人の役割で文を変えて示す）… 画面だけが決めること。frontend の WaypointPanel.test.tsx と store/map.test.ts が確かめる
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, expect, test } from 'vitest';
import { TaskStatus } from '@prisma/client';
import { eventually, givenSetting, givenTask, givenVehicle, setupScenario, testDb } from '../../support';

const world = setupScenario();

const demoMapFile = path.join(process.env.WAYPOINTS_DIR!, 'waypoints', 'demo_map.yaml');
const keptFile = `${demoMapFile}.kept`;

afterEach(() => {
  // ほかのテストのために、demo_map のための地点のファイルを戻す
  if (fs.existsSync(keptFile)) fs.renameSync(keptFile, demoMapFile);
});

test('MAP-021 使用する地図のための地点のファイルが無ければ、運行管理システムは共通の地点を使わず、割り当てずに待ちの理由を付ける', async () => {
  // Given 使用する地図は demo_map で、demo_map のための地点のファイルは無い
  await givenSetting('dispatch.auto_enabled', 'ON');
  await givenSetting('map.active', 'demo_map');
  fs.renameSync(demoMapFile, keptFile);
  // And 共通の地点のファイルに、名前 Dock-A がある
  expect(fs.readFileSync(path.join(process.env.WAYPOINTS_DIR!, 'waypoints.yaml'), 'utf-8')).toMatch(/name: "?Dock-A"?\s/);
  // And AGV-01 は空いている車両である
  await givenVehicle({ id: 'AGV-01' });
  // And 割り当て待ちのタスクXの出発地が Dock-A、目的地が Dock-B で、自動割り当ての対象である
  await givenTask({ id: 'X021', title: 'タスクX', startLocation: 'Dock-A', targetLocation: 'Dock-B' });

  // When 自動割り当てが走る
  const operator = await world.api.loginAs('OPERATOR');
  await operator.post('/dispatch/auto/run');

  // Then タスクXは割り当て待ちのままである
  // And タスクXの待ちの理由は「出発地「Dock-A」が地図 demo_map にありません」
  await eventually(async () => {
    const tasks = await operator.get<{ id: string; autoDispatchNote: string | null }[]>('/tasks');
    expect(tasks.body.find((t) => t.id === 'X021')?.autoDispatchNote).toBe('出発地「Dock-A」が地図 demo_map にありません');
  });
  expect((await testDb().task.findUniqueOrThrow({ where: { id: 'X021' } })).status).toBe(TaskStatus.PENDING);
});
