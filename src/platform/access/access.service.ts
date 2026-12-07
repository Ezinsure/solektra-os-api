import { ForbiddenException, Injectable } from "@nestjs/common";
import { PrismaService } from "../../database/prisma.service";
import { AccessGrant, grantAllows, visibleDepartmentIds } from "./catalog";

@Injectable()
export class AccessService {
  constructor(private readonly prisma: PrismaService) {}

  async grantsFor(userId: string): Promise<AccessGrant[]> {
    const assignments = await this.prisma.userRole.findMany({
      where: { userId },
      include: {
        role: { include: { permissions: { include: { permission: true } } } },
      },
    });
    const grants: AccessGrant[] = [];
    for (const assignment of assignments) {
      for (const link of assignment.role.permissions) {
        grants.push({
          permission: link.permission.key,
          departmentId: assignment.departmentId,
          teamId: assignment.teamId,
        });
      }
    }
    return grants;
  }

  async assert(
    userId: string,
    permission: string,
    scope?: { departmentId?: string | null; teamId?: string | null },
  ): Promise<AccessGrant[]> {
    const grants = await this.grantsFor(userId);
    if (!grantAllows(grants, permission, scope)) {
      throw new ForbiddenException("You do not have permission to perform this action.");
    }
    return grants;
  }

  async departmentScope(userId: string, permission: string): Promise<string[] | "all"> {
    const grants = await this.grantsFor(userId);
    const scope = visibleDepartmentIds(grants, permission);
    if (scope !== "all" && scope.length === 0) {
      throw new ForbiddenException("You do not have permission to perform this action.");
    }
    return scope;
  }
}
