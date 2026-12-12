-- CreateEnum
CREATE TYPE "PointKind" AS ENUM ('NOTE', 'DECISION', 'ACTION');

-- AlterTable
ALTER TABLE "work_items" ADD COLUMN     "source_meeting_id" UUID,
ADD COLUMN     "source_point_id" UUID,
ADD COLUMN     "source_section_id" UUID;

-- AlterTable
ALTER TABLE "meetings" ADD COLUMN     "summary_version" INTEGER NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "summary_sections" (
    "id" UUID NOT NULL,
    "meeting_id" UUID NOT NULL,
    "title" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_by_id" UUID NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "summary_sections_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "summary_points" (
    "id" UUID NOT NULL,
    "section_id" UUID NOT NULL,
    "meeting_id" UUID NOT NULL,
    "kind" "PointKind" NOT NULL DEFAULT 'NOTE',
    "content" JSONB NOT NULL,
    "plain_text" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "author_id" UUID NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "summary_points_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "point_revisions" (
    "id" UUID NOT NULL,
    "point_id" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "kind" "PointKind" NOT NULL,
    "content" JSONB NOT NULL,
    "plain_text" TEXT NOT NULL,
    "editor_id" UUID NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "point_revisions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "summary_sections_meeting_id_position_idx" ON "summary_sections"("meeting_id", "position");

-- CreateIndex
CREATE INDEX "summary_points_section_id_position_idx" ON "summary_points"("section_id", "position");

-- CreateIndex
CREATE INDEX "summary_points_meeting_id_idx" ON "summary_points"("meeting_id");

-- CreateIndex
CREATE UNIQUE INDEX "point_revisions_point_id_version_key" ON "point_revisions"("point_id", "version");

-- CreateIndex
CREATE INDEX "work_items_source_point_id_idx" ON "work_items"("source_point_id");

-- AddForeignKey
ALTER TABLE "work_items" ADD CONSTRAINT "work_items_source_meeting_id_fkey" FOREIGN KEY ("source_meeting_id") REFERENCES "meetings"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "work_items" ADD CONSTRAINT "work_items_source_point_id_fkey" FOREIGN KEY ("source_point_id") REFERENCES "summary_points"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "summary_sections" ADD CONSTRAINT "summary_sections_meeting_id_fkey" FOREIGN KEY ("meeting_id") REFERENCES "meetings"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "summary_sections" ADD CONSTRAINT "summary_sections_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "summary_points" ADD CONSTRAINT "summary_points_section_id_fkey" FOREIGN KEY ("section_id") REFERENCES "summary_sections"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "summary_points" ADD CONSTRAINT "summary_points_author_id_fkey" FOREIGN KEY ("author_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "point_revisions" ADD CONSTRAINT "point_revisions_point_id_fkey" FOREIGN KEY ("point_id") REFERENCES "summary_points"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "point_revisions" ADD CONSTRAINT "point_revisions_editor_id_fkey" FOREIGN KEY ("editor_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
