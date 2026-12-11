// fleet-monitoring/application/deleteOldVehicleLogs.ts
// 設定「ログの保存期間」を過ぎた車両の記録を消す（SETTINGS-103）。日付が替わった直後に1日1回走る（入口は inbound/vehicleLogCleanupWatcher.ts）。
// 日付で数え、今日を含めて保存期間の日数分を残す（開発者向けの記録の SETTINGS-118 と同じ数え方）。
// 消すのは車両の記録だけ。タスクとその履歴、設定の申請の履歴は消さない。削除した車両の記録も、期間を過ぎたら消す
import type { Clock, Logger, VehicleLogCleaner } from './ports';

/** 残す記録の最初の時刻（今日を含めて days 日前の 0 時。運行管理システムの時計の時差で数える） */
export function vehicleLogsKeepFrom(now: Date, days: number): Date {
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() - (days - 1));
}

export function makeDeleteOldVehicleLogs(deps: { logs: VehicleLogCleaner; retentionDays: () => Promise<number>; clock: Clock; logger: Logger }) {
  return async (): Promise<{ days: number; keepFrom: Date; deleted: number }> => {
    const days = await deps.retentionDays();
    const keepFrom = vehicleLogsKeepFrom(deps.clock.now(), days);
    const deleted = await deps.logs.deleteBefore(keepFrom);
    if (deleted > 0) {
      deps.logger.info({ event: 'VEHICLE_LOGS_DELETED', msg: `保存期間（${days}日）を過ぎた車両の記録を ${deleted} 件消した`, detail: { days, keepFrom: keepFrom.toISOString(), deleted } });
    }
    return { days, keepFrom, deleted };
  };
}

export type DeleteOldVehicleLogs = ReturnType<typeof makeDeleteOldVehicleLogs>;
