// 同時に起きる操作のシナリオで使う道具（spec/dispatch の DISPATCH-022・023・024・037・045・051・125）。
// 順番は、テストが DB の行をロックして backend を狙った地点で止めて起こす（test/support/locks.ts。docs/architecture.md の 16.1）。
// backend がどの行をどの順でロックするか（backend/src を読んで確かめた）：
//   - 割り当て（src/dispatch/application/assignTask.ts）… 車両の行を SELECT … FOR UPDATE → 最新の車両で確かめ直す → タスクを PENDING のときだけ書き換える
//   - 取り消し（src/dispatch/application/cancelTask.ts）… 担当の車両があれば車両の行 → タスクの行の順に SELECT … FOR UPDATE（割り当て待ちのタスクはタスクの行だけ）
//   - 車両からの進捗（taskProgressService.ts）… タスクを読む（ロックしない）→ 終わっていないときだけ書く（UPDATE。行ロックを取る）
//   - 再発行（taskController.ts の reissueTask）… 再発行済みかを読む（ロックしない）→ 新しいタスクを INSERT（reissued_from_task_id の一意の索引）
import type { ApiClient, HeldLock } from '../../support';
import { lockRow, waitForLockWaiters } from '../../support';

/** 割り当てを決め直すときの待ちの理由（src/dispatch/wording.ts の REPLANNING） */
export const NOTE_REDECIDING = '割り当てを決め直しています';

/** backend が実行中の文（pg_stat_activity の query）の形 */
export const SQL = {
  /** 割り当て・中止が車両の行をロックする（src/dispatch/outbound/prismaDispatchRepositories.ts） */
  lockVehicle: /FROM vehicles WHERE id = \$1 FOR UPDATE/,
  /** 取り消しがタスクの行をロックする（src/dispatch/outbound/prismaDispatchRepositories.ts） */
  lockTask: /FROM tasks WHERE id = \$1 FOR UPDATE/,
  /** タスクの行を書き換える（taskProgressService.ts の updateMany など） */
  updateTask: /^UPDATE "public"\."tasks"/,
  /** タスクを作る（再発行） */
  insertTask: /^INSERT INTO "public"\."tasks"/,
};

export interface AutoRunBody {
  assigned: number;
  enabled: boolean;
  waiting: Record<string, string>;
}

/**
 * 車両の行をロックしてから割り当てを始め、backend が割り当て先にその車両を選んで、書き込む前（車両のロック）で待っているところまで進める。
 * start … 割り当てを起こす操作（「今すぐ割り当て」や手動の割り当て）。返り値の pending はロックを放すまで終わらない
 */
export async function startAssignHeldAtVehicle<T>(
  vehicleId: string,
  start: () => Promise<T>,
): Promise<{ lock: HeldLock; pending: Promise<T> }> {
  const lock = await lockRow('vehicles', vehicleId);
  const pending = start();
  await waitForLockWaiters(SQL.lockVehicle);
  return { lock, pending };
}

/** 自動割り当て（「今すぐ割り当て」= POST /api/dispatch/auto/run）を、車両の行のロックで止めて始める */
export function startAutoRunHeldAtVehicle(operator: ApiClient, vehicleId: string) {
  return startAssignHeldAtVehicle(vehicleId, () => operator.post<AutoRunBody>('/dispatch/auto/run'));
}
