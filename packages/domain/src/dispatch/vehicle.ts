// dispatch/vehicle.ts
// 運行管理から見た車両の状態（車両が報告した事実の写し。docs/architecture.md の 10.2）。何にも依存しない
// 状態の名前は Prisma の enum VehicleStatus と同じ文字列

export const VehicleStatus = {
  IDLE: 'IDLE', // 待機中
  RUNNING: 'RUNNING', // 作業中
  CHARGING: 'CHARGING', // 充電中
  ERROR: 'ERROR', // 異常停止中
  OFFLINE: 'OFFLINE', // 通信断
} as const;
export type VehicleStatus = (typeof VehicleStatus)[keyof typeof VehicleStatus];

/**
 * タスクを取り消した（中止した）あと、車両を待機中に戻すか。
 * ほかに受け持っているタスクがなく、異常停止中・通信断でなければ戻す（DISPATCH-031・033）
 */
export function shouldReturnToIdle(status: VehicleStatus, otherActiveTasks: number): boolean {
  return otherActiveTasks === 0 && status !== VehicleStatus.ERROR && status !== VehicleStatus.OFFLINE;
}

/**
 * タスクを手で完了・失敗にしたあと、車両を待機中に戻すか。ほかに受け持っているタスクがなければ戻す（DISPATCH-103・104）。
 * 取り消し（shouldReturnToIdle）と違い、車両の状態は見ない（異常停止中・通信断でも戻す。今の動きのまま。docs/architecture.md の 11.1）
 */
export function shouldReleaseAfterManualFinish(otherActiveTasks: number): boolean {
  return otherActiveTasks === 0;
}
