-- Substring search needs the trigram extension and GIN indexes.
CREATE EXTENSION IF NOT EXISTS pg_trgm;

CREATE INDEX IF NOT EXISTS "work_items_title_trgm_idx" ON "work_items" USING GIN ("title" gin_trgm_ops);
CREATE INDEX IF NOT EXISTS "projects_name_trgm_idx" ON "projects" USING GIN ("name" gin_trgm_ops);
CREATE INDEX IF NOT EXISTS "projects_key_trgm_idx" ON "projects" USING GIN ("key" gin_trgm_ops);
CREATE INDEX IF NOT EXISTS "meetings_title_trgm_idx" ON "meetings" USING GIN ("title" gin_trgm_ops);
CREATE INDEX IF NOT EXISTS "users_email_trgm_idx" ON "users" USING GIN ("email" gin_trgm_ops);
CREATE INDEX IF NOT EXISTS "users_first_name_trgm_idx" ON "users" USING GIN ("first_name" gin_trgm_ops);
CREATE INDEX IF NOT EXISTS "users_last_name_trgm_idx" ON "users" USING GIN ("last_name" gin_trgm_ops);

-- Exact ticket reference lookup (KEY-number) and recent ordering.
CREATE INDEX IF NOT EXISTS "work_items_project_id_number_idx" ON "work_items" ("project_id", "number");
CREATE INDEX IF NOT EXISTS "work_items_updated_at_idx" ON "work_items" ("updated_at" DESC);
CREATE INDEX IF NOT EXISTS "projects_updated_at_idx" ON "projects" ("updated_at" DESC);
CREATE INDEX IF NOT EXISTS "meetings_updated_at_idx" ON "meetings" ("updated_at" DESC);
