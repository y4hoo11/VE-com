// 画面・応答・履歴に出す状態の名前。用語集（spec/glossary.md）の言葉に合わせる。
// 名前を変えるときは、frontend/src/store/data.ts の ST・TS もそろえる。
import { TaskStatus, VehicleStatus } from '@prisma/client';

export const TASK_STATUS_JA: Record<TaskStatus, string> = {
  PENDING: '割り当て待ち',
  ASSIGNED: '割り当て済み',
  IN_PROGRESS: '実行中',
  COMPLETED: '完了',
  FAILED: '失敗',
  CANCELLED: '取り消し済み',
};

export const VEHICLE_STATUS_JA: Record<VehicleStatus, string> = {
  IDLE: '待機中',
  RUNNING: '作業中',
  CHARGING: '充電場所で待機',
  ERROR: '異常停止中',
  OFFLINE: '通信断',
};
