export const PERMISSIONS = [
  ["users.view", "View user accounts"],
  ["users.create", "Create user accounts"],
  ["users.update", "Update user accounts"],
  ["users.deactivate", "Deactivate user accounts"],
  ["departments.view", "View departments"],
  ["departments.manage", "Create and update departments"],
  ["teams.view", "View teams"],
  ["teams.manage", "Create and update teams"],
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
  ["bugs.view", "View bugs"],
  ["bugs.create", "Report bugs"],
  ["bugs.update", "Update bugs"],
  ["meetings.view", "View meetings"],
  ["meetings.create", "Create meetings"],
  ["meetings.update", "Update meetings"],
  ["meetings.review", "Review meeting contributions"],
  ["meetings.approve", "Approve meeting contributions"],
  ["contributions.submit", "Submit contributions"],
  ["requirements.view", "View approved requirements"],
  ["requirements.convert", "Convert requirements into tasks"],
  ["comments.create", "Add comments"],
  ["reports.view", "View reports"],
  ["reports.export", "Export reports"],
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
      "bugs.view",
      "bugs.create",
      "bugs.update",
      "meetings.view",
      "meetings.create",
      "meetings.update",
      "meetings.review",
      "meetings.approve",
      "contributions.submit",
      "requirements.view",
      "requirements.convert",
      "comments.create",
      "reports.view",
      "files.manage",
      "notifications.view",
    ],
  },
  department_lead: {
    name: "Department Lead",
    description: "Oversees department delivery, approvals, and reporting.",
    permissions: [
      "users.view",
      "departments.view",
      "teams.view",
      "projects.view",
      "projects.create",
      "projects.update",
      "projects.manage_members",
      "tasks.view",
      "tasks.create",
      "tasks.update",
      "tasks.assign",
      "bugs.view",
      "bugs.create",
      "bugs.update",
      "meetings.view",
      "meetings.create",
      "meetings.update",
      "meetings.review",
      "meetings.approve",
      "contributions.submit",
      "requirements.view",
      "requirements.convert",
      "comments.create",
      "reports.view",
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
      "bugs.view",
      "bugs.create",
      "bugs.update",
      "meetings.view",
      "meetings.create",
      "meetings.update",
      "contributions.submit",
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
      "contributions.submit",
      "comments.create",
      "notifications.view",
      "files.manage",
    ],
  },
  management: {
    name: "Management",
    description: "Views approved organizational reports without operational administration.",
    permissions: [
      "departments.view",
      "teams.view",
      "projects.view",
      "reports.view",
      "reports.export",
      "meetings.view",
      "requirements.view",
      "notifications.view",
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
