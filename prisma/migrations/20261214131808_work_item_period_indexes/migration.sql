-- CreateIndex
CREATE INDEX "work_items_assignee_id_completed_at_idx" ON "work_items"("assignee_id", "completed_at");

-- CreateIndex
CREATE INDEX "work_items_project_id_completed_at_idx" ON "work_items"("project_id", "completed_at");

-- CreateIndex
CREATE INDEX "work_items_project_id_created_at_idx" ON "work_items"("project_id", "created_at");
