// spec/map/active-map.feature の「地点は、使用する地図のための地点のファイルから引く」のシナリオのテスト（自動割り当てで地点を引く）。
// 外の窓口（HTTP の API・MQTT・DB）だけを通す（docs/architecture.md の 16.1）。「自動割り当てが走る」は、オペレーターの「今すぐ割り当て」で起こす。
// 地点のファイルは、test/support/setupEnv.ts がこのテストのファイルのために写した一時フォルダー（WAYPOINTS_DIR）にある。
// シナリオの Given の地点にそろえるため、その一時フォルダーの warehouse_a のためのファイルと、共通の waypoints.yaml を、このファイルの頭で書き換える
//
// 書いていないもの：
//   - MAP-090（画面での地点名の引き方）… 画面だけが決めること。frontend のテストで扱う
import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';
import { TaskStatus } from '@prisma/client';
import { eventually, givenSetting, givenTask, givenVehicle, setupScenario, testDb } from '../../support';

const world = setupScenario();

const WAREHOUSE = 'warehouse_a';

// 使用する地図 warehouse_a の地点のファイル：名前 Dock-A（x 1.0・y 2.0）・別名「入荷口A」と、名前 Dock-B（x 5.0・y 2.0）。Dock-C は無い
fs.writeFileSync(
  path.join(process.env.WAYPOINTS_DIR!, 'waypoints', `${WAREHOUSE}.yaml`),
  ['waypoints:', '  - name: "Dock-A"', '    x: 1.0', '    y: 2.0', '    aliases: ["入荷口A"]', '  - name: "Dock-B"', '    x: 5.0', '    y: 2.0', ''].join('\n'),
);
// 共通の地点のファイル：地点 Dock-C（x 3.0・y 2.0）がある
fs.writeFileSync(path.join(process.env.WAYPOINTS_DIR!, 'waypoints.yaml'), ['waypoints:', '  - name: "Dock-C"', '    x: 3.0', '    y: 2.0', ''].join('\n'));

/** 使用する地図は warehouse_a、自動割り当ては ON。Background の AGV-01 は、引数の位置で warehouse_a にいる空いている車両 */
async function background(agv01: { x: number; y: number }) {
  await givenSetting('dispatch.auto_enabled', 'ON');
  await givenSetting('map.active', WAREHOUSE);
  await givenVehicle({ id: 'AGV-01', currentX: agv01.x, currentY: agv01.y, currentMapId: WAREHOUSE });
  return world.api.loginAs('OPERATOR');
}

test.each(['Dock-A', 'dock-a', '　Dock-A　', '入荷口A'])(
  'MAP-020 運行管理システムは、地点名を、前後の空白を取り、大文字・小文字を区別せず、名前と別名で引く（出発地「%s」）',
  async (start) => {
    // Given 車両 AGV-02 も登録されている
    // And AGV-01 が x 1.0・y 4.0 に、AGV-02 が x 1.0・y 12.0 にいて、どちらも空いている車両である
    const operator = await background({ x: 1.0, y: 4.0 });
    await givenVehicle({ id: 'AGV-02', currentX: 1.0, currentY: 12.0, currentMapId: WAREHOUSE });
    // And 割り当て待ちのタスクXの出発地が「<出発地>」、目的地が Dock-B で、自動割り当ての対象である
    await givenTask({ id: 'X020', title: 'タスクX', startLocation: start, targetLocation: 'Dock-B' });

    // When 自動割り当てが走る
    await operator.post('/dispatch/auto/run');

    // Then タスクXは、出発地 Dock-A（x 1.0・y 2.0）に近い AGV-01 に割り当てられる
    await world.vehicles.waitForCommand('AGV-01', (c) => c.type === 'TASK_ASSIGN' && c.taskId === 'X020');
    expect(await testDb().task.findUniqueOrThrow({ where: { id: 'X020' } })).toMatchObject({ status: TaskStatus.ASSIGNED, assignedVehicleId: 'AGV-01' });
    // 出発地までの距離は、Dock-A（x 1.0・y 2.0）から測っている（AGV-01 の x 1.0・y 4.0 から 2 m）
    const notes = (await testDb().taskHistory.findMany({ where: { taskId: 'X020' } })).map((h) => h.note);
    expect(notes).toContainEqual(expect.stringContaining(`${start} まで約 2.0 m`));
  },
);

test('MAP-038 使用する地図の地点のファイルはあるが、地点が無いなら、共通の地点のファイルにあっても、運行管理システムは割り当てずに待ちの理由を付ける', async () => {
  // Given AGV-01 は空いている車両である
  // And 使用する地図 warehouse_a の地点のファイルはあるが、地点 Dock-C が無い
  // And 共通の地点のファイルには、地点 Dock-C（x 3.0・y 2.0）がある
  // （AGV-01 は、共通の地点のファイルの Dock-C の上にいる。使ってしまえば一番近い）
  const operator = await background({ x: 3.0, y: 2.0 });
  expect(fs.readFileSync(path.join(process.env.WAYPOINTS_DIR!, 'waypoints', `${WAREHOUSE}.yaml`), 'utf-8')).not.toContain('Dock-C');
  // And 割り当て待ちのタスクXの出発地が Dock-C で、自動割り当ての対象である
  await givenTask({ id: 'X038', title: 'タスクX', startLocation: 'Dock-C', targetLocation: 'Dock-B' });

  // When 自動割り当てが走る
  await operator.post('/dispatch/auto/run');

  // Then タスクXの待ちの理由は「出発地「Dock-C」が地図 warehouse_a にありません」
  await eventually(async () => {
    const tasks = await operator.get<{ id: string; autoDispatchNote: string | null }[]>('/tasks');
    expect(tasks.body.find((t) => t.id === 'X038')?.autoDispatchNote).toBe('出発地「Dock-C」が地図 warehouse_a にありません');
  });
  // And タスクXは割り当て待ちのままである
  expect((await testDb().task.findUniqueOrThrow({ where: { id: 'X038' } })).status).toBe(TaskStatus.PENDING);
  expect(world.vehicles.commandsFor('AGV-01')).toEqual([]);
});
