-- L3 の申請で同意した誓約の文を残す（spec/settings/change-requests.feature の SETTINGS-071）
ALTER TABLE "setting_change_requests" ADD COLUMN "pledges" TEXT[] DEFAULT ARRAY[]::TEXT[];
