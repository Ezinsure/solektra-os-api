import { ForbiddenException, Injectable } from "@nestjs/common";
import { PrismaService } from "../../database/prisma.service";
import { AccessGrant, grantAllows, visibleDepartmentIds } from "./catalog";

const GRANT_TTL_MS = 20_000;

@Injectable()
export class AccessService {
  private readonly grantCache = new Map<string, { at: number; grants: AccessGrant[] }>();
  private readonly grantLoads = new Map<string, Promise<AccessGrant[]>>();

  constructor(private readonly prisma: PrismaService) {}

  async grantsFor(userId: string): Promise<AccessGrant[]> {
    const cached = this.grantCache.get(userId);
    if (cached && Date.now() - cached.at < GRANT_TTL_MS) {
      return cached.grants;
    }
    const pending = this.grantLoads.get(userId);
    if (pending) return pending;

    const load = this.loadGrants(userId)
      .then((grants) => {
        this.grantCache.set(userId, { at: Date.now(), grants });
        return grants;
      })
      .finally(() => this.grantLoads.delete(userId));
    this.grantLoads.set(userId, load);
    return load;
  }

  private async loadGrants(userId: string): Promise<AccessGrant[]> {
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
