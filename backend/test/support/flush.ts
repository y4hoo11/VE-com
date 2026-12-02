// 「車両に何も送られない」を確かめるための印。backend がここまでに車両へ送った命令が、全部 FakeVehicles に届いたことを確かめる。
// 印の車両（異常停止中）に割り当て済みの印のタスクを置き、API で取り消して、中止の命令（CANCEL_TASK）が届くまで待つ。
// backend の命令は1つの MQTT の接続から送られ（割り当て・中止は QoS 1、ほかの命令は QoS 0）、ブローカー（Mosquitto）は1つの送り手の分を受け取った順に届けるので、
// 印が届いたら、それより前に送られた命令も届いている。
// 印の車両は異常停止中なので、取り消しても待機中にならず、自動割り当ても走らない（DISPATCH-033）。印の車両とタスクの ID は flush で始まる
import { TaskStatus, VehicleStatus } from '@prisma/client';
import type { ApiClient } from './api';
import { givenTask, givenVehicle } from './db';
import type { FakeVehicles } from './vehicles';

let seq = 0;

export async function flushCommands(vehicles: FakeVehicles, operator: ApiClient): Promise<string> {
  const id = `flush${++seq}`;
  await givenVehicle({ id, status: VehicleStatus.ERROR });
  await givenTask({ id, title: `印${seq}`, status: TaskStatus.ASSIGNED, assignedVehicleId: id });
  const res = await operator.delete(`/tasks/${id}`);
  if (res.status !== 200) throw new Error(`印のタスクを取り消せませんでした（${res.status}）: ${JSON.stringify(res.body)}`);
  await vehicles.waitForCommand(id, (c) => c.action === 'CANCEL_TASK' && c.taskId === id);
  return id;
}
