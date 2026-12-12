import { Prisma } from "@prisma/client";

/**
 * A team's leader holds the team lead role in the team's department. When a person no longer
 * leads any team there, they go back to the employee role. Administrators keep their own role.
 */
export async function syncLeadRole(tx: Prisma.TransactionClient, userId: string, departmentId: string): Promise<void> {
  const keepsOwnRole = await tx.userRole.count({
    where: {
      userId,
      OR: [{ role: { key: "platform_admin" } }, { role: { key: "department_admin" }, departmentId }],
    },
  });
  if (keepsOwnRole > 0) return;
  const isMember = await tx.departmentMembership.count({ where: { userId, departmentId } });
  if (isMember === 0) return;
  const leads = await tx.team.count({ where: { leaderId: userId, departmentId } });
  await tx.userRole.deleteMany({ where: { userId, departmentId, role: { key: { in: ["team_lead", "employee"] } } } });
  const role = await tx.role.findUniqueOrThrow({ where: { key: leads > 0 ? "team_lead" : "employee" } });
  await tx.userRole.create({ data: { userId, roleId: role.id, departmentId } });
}
