-- CreateEnum
CREATE TYPE "ProjectHealth" AS ENUM ('HEALTHY', 'AT_RISK', 'DELAYED', 'ON_HOLD', 'COMPLETED');

-- AlterTable
ALTER TABLE "projects" ADD COLUMN     "health_note" TEXT,
ADD COLUMN     "health_override" "ProjectHealth";

-- AlterTable
ALTER TABLE "work_items" ADD COLUMN     "completed_at" TIMESTAMP(3);
