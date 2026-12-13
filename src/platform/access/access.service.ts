import { ForbiddenException, Injectable } from "@nestjs/common";
import { AccountStatus } from "@prisma/client";
import { PrismaService } from "../../database/prisma.service";
import { AccessGrant, grantAllows, visibleDepartmentIds } from "./catalog";

/**
 * Backstop only. Every operation that changes roles, memberships, or account status clears the
 * cache through `invalidate`. The time limit covers a change made by another server instance and
 * must not exceed 10 seconds (QUALITY_STANDARDS.md section 8.2).
 */
export const CACHE_TTL_MS = 10_000;

export interface ActiveUser {
  id: string;
  email: string;
  firstName: string;
  lastName: string;
  status: AccountStatus;
  timezone: string;
}

@Injectable()
export class AccessService {
  private readonly grantCache = new Map<string, { at: number; grants: AccessGrant[] }>();
  private readonly grantLoads = new Map<string, Promise<AccessGrant[]>>();
  private readonly userCache = new Map<string, { at: number; user: ActiveUser | null }>();
  /** Raised by every invalidation. A load that started before one must not fill the cache. */
  private epoch = 0;

  constructor(private readonly prisma: PrismaService) {}

  /**
   * Forgets what is known about one user, or about everyone. Call it from any operation that
   * changes roles, memberships, team leadership, or account status, after the change is saved.
   */
  invalidate(userId?: string): void {
    this.epoch += 1;
    if (userId) {
      this.grantCache.delete(userId);
      this.grantLoads.delete(userId);
      this.userCache.delete(userId);
      return;
    }
    this.grantCache.clear();
    this.grantLoads.clear();
    this.userCache.clear();
  }

  /** The account behind a session, or null when it does not exist or is not active. */
  async activeUser(userId: string): Promise<ActiveUser | null> {
    const cached = this.userCache.get(userId);
    if (cached && Date.now() - cached.at < CACHE_TTL_MS) return cached.user;
    const epoch = this.epoch;
    const row = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, email: true, firstName: true, lastName: true, status: true, timezone: true },
    });
    const user = row && row.status === AccountStatus.ACTIVE ? row : null;
    if (epoch === this.epoch) this.userCache.set(userId, { at: Date.now(), user });
    return user;
  }

  async grantsFor(userId: string): Promise<AccessGrant[]> {
    const cached = this.grantCache.get(userId);
    if (cached && Date.now() - cached.at < CACHE_TTL_MS) {
      return cached.grants;
    }
    const pending = this.grantLoads.get(userId);
    if (pending) return pending;

    const epoch = this.epoch;
    const load = this.loadGrants(userId)
      .then((grants) => {
        if (epoch === this.epoch) this.grantCache.set(userId, { at: Date.now(), grants });
        return grants;
      })
      .finally(() => {
        if (this.grantLoads.get(userId) === load) this.grantLoads.delete(userId);
      });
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
