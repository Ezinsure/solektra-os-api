export const PERMISSIONS = [
  ["users.view", "View user accounts"],
  ["users.create", "Create user accounts"],
  ["users.update", "Update user accounts"],
  ["users.deactivate", "Deactivate and reactivate user accounts"],
  ["users.delete", "Permanently delete user accounts that have no history"],
  ["departments.view", "View departments"],
  ["departments.manage", "Create and update departments"],
  ["teams.view", "View teams"],
  ["teams.manage", "Create and update teams and their members"],
  ["roles.view", "View roles and permissions"],
  ["roles.assign", "Assign roles"],
  ["audit.view", "View the audit log"],
  ["projects.view", "View projects"],
  ["projects.create", "Create projects"],
  ["projects.update", "Update projects"],
  ["projects.manage_members", "Manage project membership"],
  ["tasks.view", "View tasks"],
  ["tasks.create", "Create tasks"],
  ["tasks.update", "Update tasks"],
  ["tasks.assign", "Assign tasks"],
  ["sprints.manage", "Plan, start, and complete sprints"],
  ["bugs.view", "View bugs"],
  ["bugs.create", "Report bugs"],
  ["bugs.update", "Update bugs"],
  ["meetings.view", "View meetings"],
  ["meetings.create", "Create meetings"],
  ["meetings.update", "Update meetings"],
  ["comments.create", "Add comments"],
  ["reports.view", "View reports"],
  ["reports.export", "Export reports"],
  ["performance.view", "View an individual's delivery insight"],
  ["files.manage", "Upload and download files"],
  ["notifications.view", "View notifications"],
  ["settings.manage", "Manage platform settings"],
] as const;

export type PermissionKey = (typeof PERMISSIONS)[number][0];

const ALL = PERMISSIONS.map(([key]) => key);

export const ROLE_DEFINITIONS: Record<string, { name: string; description: string; permissions: PermissionKey[] }> = {
  platform_admin: {
    name: "Platform Admin",
    description: "Manages platform-wide configuration, users, departments, and access.",
    permissions: ALL,
  },
  department_admin: {
    name: "Department Admin",
    description: "Manages users, teams, and settings inside one department.",
    permissions: [
      "users.view",
      "users.create",
      "users.update",
      "users.deactivate",
      "departments.view",
      "teams.view",
      "teams.manage",
      "roles.view",
      "roles.assign",
      "audit.view",
      "projects.view",
      "projects.create",
      "projects.update",
      "projects.manage_members",
      "tasks.view",
      "tasks.create",
      "tasks.update",
      "tasks.assign",
      "sprints.manage",
      "bugs.view",
      "bugs.create",
      "bugs.update",
      "meetings.view",
      "meetings.create",
      "meetings.update",
      "comments.create",
      "reports.view",
      "performance.view",
      "files.manage",
      "notifications.view",
    ],
  },
  team_lead: {
    name: "Team Lead",
    description: "Coordinates team assignments and delivery.",
    permissions: [
      "users.view",
      "departments.view",
      "teams.view",
      "projects.view",
      "tasks.view",
      "tasks.create",
      "tasks.update",
      "tasks.assign",
      "sprints.manage",
      "bugs.view",
      "bugs.create",
      "bugs.update",
      "meetings.view",
      "meetings.create",
      "meetings.update",
      "comments.create",
      "notifications.view",
      "files.manage",
    ],
  },
  employee: {
    name: "Employee",
    description: "Performs assigned work and participates in department workflows.",
    permissions: [
      "departments.view",
      "teams.view",
      "projects.view",
      "tasks.view",
      "tasks.update",
      "bugs.view",
      "bugs.create",
      "meetings.view",
      "comments.create",
      "notifications.view",
      "files.manage",
    ],
  },
};

export interface AccessGrant {
  permission: string;
  departmentId: string | null;
  teamId: string | null;
}

export function grantAllows(
  grants: AccessGrant[],
  permission: string,
  scope?: { departmentId?: string | null; teamId?: string | null },
): boolean {
  return grants.some((grant) => {
    if (grant.permission !== permission) {
      return false;
    }
    if (grant.departmentId && grant.departmentId !== scope?.departmentId) {
      return false;
    }
    if (grant.teamId && grant.teamId !== scope?.teamId) {
      return false;
    }
    return true;
  });
}

export function visibleDepartmentIds(grants: AccessGrant[], permission: string): string[] | "all" {
  const matching = grants.filter((grant) => grant.permission === permission);
  if (matching.some((grant) => !grant.departmentId && !grant.teamId)) {
    return "all";
  }
  return [...new Set(matching.map((grant) => grant.departmentId).filter((id): id is string => Boolean(id)))];
}
