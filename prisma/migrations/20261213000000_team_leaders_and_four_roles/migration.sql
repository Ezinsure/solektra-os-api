-- Each team gets a leader, and the roles are reduced to four:
-- platform_admin, department_admin, team_lead, and employee.

ALTER TABLE "teams" ADD COLUMN "leader_id" UUID;

CREATE INDEX "teams_leader_id_idx" ON "teams"("leader_id");

ALTER TABLE "teams" ADD CONSTRAINT "teams_leader_id_fkey" FOREIGN KEY ("leader_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- The management role may be held without a department. An employee needs one, so stop
-- rather than guess what access such a person should keep.
DO $$
DECLARE
  n integer;
BEGIN
  SELECT count(*) INTO n
  FROM user_roles ur JOIN roles r ON r.id = ur.role_id
  WHERE r.key = 'management' AND ur.department_id IS NULL;
  IF n > 0 THEN
    RAISE EXCEPTION 'Stopped: % management role assignment(s) have no department. Give them a department or remove them first.', n;
  END IF;
END $$;

-- Department leads become team leads. Management users become employees.
UPDATE user_roles
SET role_id = (SELECT id FROM roles WHERE key = 'team_lead')
WHERE role_id = (SELECT id FROM roles WHERE key = 'department_lead')
  AND EXISTS (SELECT 1 FROM roles WHERE key = 'team_lead');

UPDATE user_roles
SET role_id = (SELECT id FROM roles WHERE key = 'employee')
WHERE role_id = (SELECT id FROM roles WHERE key = 'management')
  AND EXISTS (SELECT 1 FROM roles WHERE key = 'employee');

-- A person who now holds the same role twice keeps one assignment.
DELETE FROM user_roles a
USING user_roles b
WHERE a.id > b.id
  AND a.user_id = b.user_id
  AND a.role_id = b.role_id
  AND a.department_id IS NOT DISTINCT FROM b.department_id
  AND a.team_id IS NOT DISTINCT FROM b.team_id;

DELETE FROM roles WHERE key IN ('department_lead', 'management');
