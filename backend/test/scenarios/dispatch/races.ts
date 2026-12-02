// 同時に起きる操作のシナリオで使う道具（spec/dispatch の DISPATCH-023・024・037・038・045・125）。
// 2つの操作を外の窓口から同時に始め、始めるずれを回ごとに変えて、いろいろな順番を起こす。
// どの順番になったかは、外から見える結果（応答・DB・車両に届いた命令・画面への知らせ）で見分ける
import { TaskStatus, VehicleStatus, type TaskHistory } from '@prisma/client';
import { givenTask, testDb, type ApiClient, type ApiResponse } from '../../support';

/** 割り当てを決め直すときの待ちの理由（autoDispatchService.ts） */
export const NOTE_REDECIDING = '割り当てを決め直しています';

/**
 * i 回目に、2つの操作を始めるずれ（ミリ秒）。[1つ目, 2つ目]。
 * 先に始めるほうを1回ごとに入れ替え、ずれを 0〜maxMs ミリ秒の間で stepMs ずつ変える。
 * 結果を待つための時間ではない（結果は応答と eventually で待つ）
 */
export function offsets(i: number, maxMs = 12, stepMs = 1): [number, number] {
  const d = (Math.floor(i / 2) * stepMs) % (maxMs + 1);
  return i % 2 === 0 ? [0, d] : [d, 0];
}

/** i 回目に、2つ目の操作を遅らせる時間（ミリ秒）。fromMs〜toMs を 1 ミリ秒ずつ回る */
export function sweep(i: number, fromMs: number, toMs: number): number {
  return fromMs + (i % (toMs - fromMs + 1));
}

/** ms ミリ秒たってから fn を始める */
export function startAfter<T>(ms: number, fn: () => Promise<T>): Promise<T> {
  return new Promise<void>((resolve) => setTimeout(resolve, ms)).then(fn);
}

export interface AutoRunBody {
  assigned: number;
  enabled: boolean;
  waiting: Record<string, string>;
}

/**
 * 自動割り当て（「今すぐ割り当て」= POST /api/dispatch/auto/run）と、タスクの取り消し（DELETE /api/tasks/:id）を同時に始める。
 * 起きた順番：
 *   - before-plan … 自動割り当てがタスクを読む前に取り消しが書き込まれた（タスクは候補に出てこない）
 *   - after-plan  … 自動割り当てがタスクXの割り当て先に車両を選んだあと、書き込む前に取り消しが書き込まれた
 *                   （応答の待ちの理由が「割り当てを決め直しています」。DISPATCH-024・037）
 *   - assign-first … 自動割り当てが書き込んだあとに取り消した（履歴に割り当て済みが残る。DISPATCH-038）
 */
export type CancelRaceOrder = 'before-plan' | 'after-plan' | 'assign-first';

export interface CancelRaceResult {
  order: CancelRaceOrder;
  run: ApiResponse<AutoRunBody>;
  cancel: ApiResponse<{ message?: string; error?: string }>;
  histories: TaskHistory[];
}

export async function raceAutoDispatchAndCancel(
  operator: ApiClient,
  { vehicleId, taskId, i }: { vehicleId: string; taskId: string; i: number },
): Promise<CancelRaceResult> {
  // Given 車両は待機中で、最後の定期報告は今。タスクXは割り当て待ち（出発地 Dock-A・目的地 Dock-B）
  await testDb().vehicle.update({ where: { id: vehicleId }, data: { status: VehicleStatus.IDLE, lastHeartbeat: new Date() } });
  await givenTask({ id: taskId, title: `タスク${taskId}`, startLocation: 'Dock-A', targetLocation: 'Dock-B' });

  // 取り消しは「今すぐ割り当て」を押してから 0〜40 ミリ秒あとに始める（自動割り当ては、書き込むまでに DB を何回か読むので、
  // 取り消しが早ければ before-plan・after-plan、遅ければ assign-first になる）
  const [run, cancel] = await Promise.all([
    operator.post<AutoRunBody>('/dispatch/auto/run'),
    startAfter(sweep(i, 0, 40), () => operator.delete<{ message?: string; error?: string }>(`/tasks/${taskId}`)),
  ]);
  const histories = await testDb().taskHistory.findMany({ where: { taskId }, orderBy: { id: 'asc' } });
  const order: CancelRaceOrder = histories.some((h) => h.status === TaskStatus.ASSIGNED)
    ? 'assign-first'
    : run.body.waiting?.[taskId] === NOTE_REDECIDING
      ? 'after-plan'
      : 'before-plan';
  return { order, run, cancel, histories };
}
