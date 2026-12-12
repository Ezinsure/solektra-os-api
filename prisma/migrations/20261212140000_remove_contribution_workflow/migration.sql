-- The contribution, review, and requirement workflow is removed (Phase E5, decision D-10).
-- The product owner states that none of this data exists. This block stops the migration if that is wrong,
-- so nothing is ever dropped silently. contribution_types is reference data and is not counted.
DO $$
DECLARE
  found text;
BEGIN
  SELECT string_agg(name || ' (' || n || ')', ', ') INTO found FROM (
    SELECT 'contributions' AS name, count(*) AS n FROM contributions
    UNION ALL SELECT 'review_events', count(*) FROM review_events
    UNION ALL SELECT 'contribution_comments', count(*) FROM contribution_comments
    UNION ALL SELECT 'requirements', count(*) FROM requirements
    UNION ALL SELECT 'requirement_conversions', count(*) FROM requirement_conversions
    UNION ALL SELECT 'requirement_work', count(*) FROM requirement_work
  ) counts WHERE n > 0;
  IF found IS NOT NULL THEN
    RAISE EXCEPTION 'Stopped: the contribution workflow tables contain data: %. Nothing was removed.', found;
  END IF;
END $$;

-- DropForeignKey
ALTER TABLE "contributions" DROP CONSTRAINT "contributions_department_id_fkey";

-- DropForeignKey
ALTER TABLE "contributions" DROP CONSTRAINT "contributions_meeting_id_fkey";

-- DropForeignKey
ALTER TABLE "contributions" DROP CONSTRAINT "contributions_project_id_fkey";

-- DropForeignKey
ALTER TABLE "contributions" DROP CONSTRAINT "contributions_type_id_fkey";

-- DropForeignKey
ALTER TABLE "contributions" DROP CONSTRAINT "contributions_author_id_fkey";

-- DropForeignKey
ALTER TABLE "contributions" DROP CONSTRAINT "contributions_reviewer_id_fkey";

-- DropForeignKey
ALTER TABLE "review_events" DROP CONSTRAINT "review_events_contribution_id_fkey";

-- DropForeignKey
ALTER TABLE "review_events" DROP CONSTRAINT "review_events_actor_id_fkey";

-- DropForeignKey
ALTER TABLE "contribution_comments" DROP CONSTRAINT "contribution_comments_contribution_id_fkey";

-- DropForeignKey
ALTER TABLE "contribution_comments" DROP CONSTRAINT "contribution_comments_author_id_fkey";

-- DropForeignKey
ALTER TABLE "requirements" DROP CONSTRAINT "requirements_contribution_id_fkey";

-- DropForeignKey
ALTER TABLE "requirements" DROP CONSTRAINT "requirements_department_id_fkey";

-- DropForeignKey
ALTER TABLE "requirements" DROP CONSTRAINT "requirements_project_id_fkey";

-- DropForeignKey
ALTER TABLE "requirement_conversions" DROP CONSTRAINT "requirement_conversions_requirement_id_fkey";

-- DropForeignKey
ALTER TABLE "requirement_conversions" DROP CONSTRAINT "requirement_conversions_converted_by_id_fkey";

-- DropForeignKey
ALTER TABLE "requirement_work" DROP CONSTRAINT "requirement_work_requirement_id_fkey";

-- DropForeignKey
ALTER TABLE "requirement_work" DROP CONSTRAINT "requirement_work_work_item_id_fkey";

-- DropTable
DROP TABLE "contribution_types";

-- DropTable
DROP TABLE "contributions";

-- DropTable
DROP TABLE "review_events";

-- DropTable
DROP TABLE "contribution_comments";

-- DropTable
DROP TABLE "requirements";

-- DropTable
DROP TABLE "requirement_conversions";

-- DropTable
DROP TABLE "requirement_work";

-- DropEnum
DROP TYPE "ContributionStatus";

-- DropEnum
DROP TYPE "RequirementStatus";

-- Permissions that only belonged to the removed workflow. Role grants are removed with them.
DELETE FROM "permissions" WHERE "key" IN ('meetings.review', 'meetings.approve', 'contributions.submit', 'requirements.view', 'requirements.convert');

-- Notifications that point to contributions can no longer be opened.
DELETE FROM "notifications" WHERE "resource_type" IN ('contribution', 'requirement');