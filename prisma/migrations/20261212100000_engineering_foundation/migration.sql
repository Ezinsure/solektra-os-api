-- CreateEnum
CREATE TYPE "WorkHistoryType" AS ENUM ('CREATED', 'STATUS', 'ASSIGNEE', 'PRIORITY', 'DUE_DATE', 'COMPLEXITY', 'TITLE');

-- DropIndex
DROP INDEX "comments_work_item_id_idx";

-- AlterTable
ALTER TABLE "work_items" ADD COLUMN     "blocked_reason" TEXT,
ADD COLUMN     "version" INTEGER NOT NULL DEFAULT 1;

-- CreateTable
CREATE TABLE "work_item_history" (
    "id" UUID NOT NULL,
    "work_item_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "actor_id" UUID NOT NULL,
    "type" "WorkHistoryType" NOT NULL,
    "from_value" TEXT,
    "to_value" TEXT,
    "from_user_id" UUID,
    "to_user_id" UUID,
    "reason" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "work_item_history_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "work_item_history_work_item_id_created_at_idx" ON "work_item_history"("work_item_id", "created_at");

-- CreateIndex
CREATE INDEX "work_item_history_project_id_created_at_idx" ON "work_item_history"("project_id", "created_at");

-- CreateIndex
CREATE INDEX "work_item_history_actor_id_created_at_idx" ON "work_item_history"("actor_id", "created_at");

-- CreateIndex
CREATE INDEX "projects_department_id_status_idx" ON "projects"("department_id", "status");

-- CreateIndex
CREATE INDEX "work_items_project_id_status_idx" ON "work_items"("project_id", "status");

-- CreateIndex
CREATE INDEX "work_items_project_id_assignee_id_idx" ON "work_items"("project_id", "assignee_id");

-- CreateIndex
CREATE INDEX "work_items_project_id_rank_idx" ON "work_items"("project_id", "rank");

-- CreateIndex
CREATE INDEX "work_items_assignee_id_status_idx" ON "work_items"("assignee_id", "status");

-- CreateIndex
CREATE INDEX "comments_work_item_id_created_at_idx" ON "comments"("work_item_id", "created_at");

-- AddForeignKey
ALTER TABLE "work_item_history" ADD CONSTRAINT "work_item_history_work_item_id_fkey" FOREIGN KEY ("work_item_id") REFERENCES "work_items"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "work_item_history" ADD CONSTRAINT "work_item_history_actor_id_fkey" FOREIGN KEY ("actor_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "work_item_history" ADD CONSTRAINT "work_item_history_from_user_id_fkey" FOREIGN KEY ("from_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "work_item_history" ADD CONSTRAINT "work_item_history_to_user_id_fkey" FOREIGN KEY ("to_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Backfill: every existing work item gets a CREATED entry so its timeline starts at creation.
INSERT INTO "work_item_history" ("id", "work_item_id", "project_id", "actor_id", "type", "to_value", "created_at")
SELECT gen_random_uuid(), "id", "project_id", "reporter_id", 'CREATED', "status"::text, "created_at"
FROM "work_items";

-- History is append-only: reject updates, deletes and truncation at the database level.
CREATE FUNCTION "work_item_history_immutable"() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'work_item_history is append-only';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "work_item_history_no_change"
BEFORE UPDATE OR DELETE ON "work_item_history"
FOR EACH ROW EXECUTE FUNCTION "work_item_history_immutable"();

CREATE TRIGGER "work_item_history_no_truncate"
BEFORE TRUNCATE ON "work_item_history"
FOR EACH STATEMENT EXECUTE FUNCTION "work_item_history_immutable"();