import { Prisma } from "@prisma/client";

/**
 * A team's leader holds the team lead role in the team's department. When a person no longer
 * leads any team there, they go back to the employee role. Administrators keep their own role.
 */
export async function syncLeadRole(tx: Prisma.TransactionClient, userId: string, departmentId: string): Promise<void> {
  await syncLeadRoles(tx, userId, [departmentId]);
}

/** Same rule as `syncLeadRole`, for every department in one round of queries. */
export async function syncLeadRoles(tx: Prisma.TransactionClient, userId: string, departmentIds: string[]): Promise<void> {
  const unique = [...new Set(departmentIds)];
  if (unique.length === 0) return;

  // Keep these sequential: Prisma interactive transactions refuse parallel queries on one client.
  const adminAssignments = await tx.userRole.findMany({
    where: {
      userId,
      OR: [{ role: { key: "platform_admin" } }, { role: { key: "department_admin" }, departmentId: { in: unique } }],
    },
    select: { departmentId: true, role: { select: { key: true } } },
  });
  const memberships = await tx.departmentMembership.findMany({
    where: { userId, departmentId: { in: unique } },
    select: { departmentId: true },
  });
  const ledTeams = await tx.team.findMany({
    where: { leaderId: userId, departmentId: { in: unique } },
    select: { departmentId: true },
  });
  const employee = await tx.role.findUniqueOrThrow({ where: { key: "employee" } });
  const teamLead = await tx.role.findUniqueOrThrow({ where: { key: "team_lead" } });

  if (adminAssignments.some((assignment) => assignment.role.key === "platform_admin")) return;
  const adminDepartments = new Set(
    adminAssignments.filter((assignment) => assignment.role.key === "department_admin").map((assignment) => assignment.departmentId),
  );
  const memberDepartments = new Set(memberships.map((membership) => membership.departmentId));
  const leadDepartments = new Set(ledTeams.map((team) => team.departmentId));
  const targets = unique.filter((departmentId) => memberDepartments.has(departmentId) && !adminDepartments.has(departmentId));
  if (targets.length === 0) return;

  await tx.userRole.deleteMany({
    where: { userId, departmentId: { in: targets }, role: { key: { in: ["team_lead", "employee"] } } },
  });
  await tx.userRole.createMany({
    data: targets.map((departmentId) => ({
      userId,
      departmentId,
      roleId: leadDepartments.has(departmentId) ? teamLead.id : employee.id,
    })),
  });
}
