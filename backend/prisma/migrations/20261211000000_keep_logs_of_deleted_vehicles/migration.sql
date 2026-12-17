-- FLEET-066: 車両を削除しても、その車両の記録と、担当したタスクの担当車両は残す（2026-12-04 に決めた）。
-- 前は、車両を削除すると記録も消え（ON DELETE CASCADE）、タスクの担当車両は空になっていた（ON DELETE SET NULL）。外部キーを外す
ALTER TABLE "vehicle_logs" DROP CONSTRAINT "vehicle_logs_vehicle_id_fkey";
ALTER TABLE "tasks" DROP CONSTRAINT "tasks_assigned_vehicle_id_fkey";

-- SETTINGS-103: 「ログの保存期間」を過ぎた記録を、日時で探して消すため
CREATE INDEX "vehicle_logs_timestamp_idx" ON "vehicle_logs"("timestamp");
