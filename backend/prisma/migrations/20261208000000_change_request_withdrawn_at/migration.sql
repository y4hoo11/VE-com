-- 申請者が取り下げた日時を残す（spec/settings/change-requests.feature の SETTINGS-020・110）
ALTER TABLE "setting_change_requests" ADD COLUMN "withdrawn_at" TIMESTAMP(3);

-- 変更待ちの申請は、承認した管理者も不承認にできる（SETTINGS-111）。同じ人の承認と不承認が両方残るので、
-- 1人1つの回答から、1人が承認と不承認を1つずつまでに変える
DROP INDEX "setting_change_reviews_request_id_user_id_key";
CREATE UNIQUE INDEX "setting_change_reviews_request_id_user_id_decision_key" ON "setting_change_reviews"("request_id", "user_id", "decision");
