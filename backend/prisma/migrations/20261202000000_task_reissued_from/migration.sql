-- AlterTable
ALTER TABLE "tasks" ADD COLUMN     "reissued_from_task_id" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "tasks_reissued_from_task_id_key" ON "tasks"("reissued_from_task_id");

-- AddForeignKey
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_reissued_from_task_id_fkey" FOREIGN KEY ("reissued_from_task_id") REFERENCES "tasks"("id") ON DELETE SET NULL ON UPDATE CASCADE;

