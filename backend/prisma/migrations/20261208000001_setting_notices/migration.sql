-- CreateEnum
CREATE TYPE "SettingNoticeKind" AS ENUM ('REJECTED', 'APPLIED');

-- CreateTable
CREATE TABLE "setting_notices" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "kind" "SettingNoticeKind" NOT NULL,
    "request_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "read_at" TIMESTAMP(3),

    CONSTRAINT "setting_notices_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "setting_notices_user_id_read_at_idx" ON "setting_notices"("user_id", "read_at");

-- AddForeignKey
ALTER TABLE "setting_notices" ADD CONSTRAINT "setting_notices_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "setting_notices" ADD CONSTRAINT "setting_notices_request_id_fkey" FOREIGN KEY ("request_id") REFERENCES "setting_change_requests"("id") ON DELETE CASCADE ON UPDATE CASCADE;

