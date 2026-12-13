import { ConflictException, ForbiddenException, Injectable, NotFoundException, UnprocessableEntityException } from "@nestjs/common";
import { AccountStatus, Prisma } from "@prisma/client";
import { PrismaService } from "../../database/prisma.service";
import { AccessService } from "../access/access.service";
import { AuditService } from "../audit/audit.service";
import { SessionsService } from "../auth/sessions.service";
import { syncLeadRoles } from "../organization/team-leads";
import { hashPassword, passwordErrors } from "../security/password";

export interface RoleAssignmentInput {
  roleKey: string;
  departmentId?: string | null;
  teamId?: string | null;
}

export interface SaveUserInput {
  email: string;
  firstName: string;
  lastName: string;
  password?: string;
  timezone?: string;
  departmentIds: string[];
  teamIds: string[];
  roles: RoleAssignmentInput[];
}

@Injectable()
export class UsersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: AccessService,
    private readonly audit: AuditService,
    private readonly sessions: SessionsService,
  ) {}

  async list(actorId: string, query: { page?: number; limit?: number; search?: string; status?: AccountStatus }) {
    const scope = await this.access.departmentScope(actorId, "users.view");
    const page = Math.max(1, query.page ?? 1);
    const limit = Math.min(100, Math.max(1, query.limit ?? 20));
    const where: Prisma.UserWhereInput = {
      ...(query.status ? { status: query.status } : {}),
      ...(query.search
        ? {
            OR: [
              { email: { contains: query.search, mode: "insensitive" } },
              { firstName: { contains: query.search, mode: "insensitive" } },
              { lastName: { contains: query.search, mode: "insensitive" } },
            ],
          }
        : {}),
      ...(scope === "all"
        ? {}
        : { departmentMemberships: { some: { departmentId: { in: scope } } } }),
    };
    const total = await this.prisma.user.count({ where });
    const users = await this.prisma.user.findMany({
      where,
      skip: (page - 1) * limit,
      take: limit,
      orderBy: [{ lastName: "asc" }, { firstName: "asc" }],
      select: userSelect,
    });
    return {
      message: "Users retrieved.",
      data: users,
      pagination: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) },
    };
  }

  async get(actorId: string, userId: string) {
    const user = await this.prisma.user.findUnique({ where: { id: userId }, select: userSelect });
    if (!user) {
      throw new NotFoundException("User not found.");
    }
    if (actorId !== userId) {
      const scope = await this.access.departmentScope(actorId, "users.view");
      if (scope !== "all" && !user.departmentMemberships.some((membership) => scope.includes(membership.departmentId))) {
        throw new NotFoundException("User not found.");
      }
    }
    return { message: "User retrieved.", data: user };
  }

  async create(actorId: string, input: SaveUserInput) {
    const scope = await this.access.departmentScope(actorId, "users.create");
    this.assertDepartmentsInScope(scope, input.departmentIds);
    await this.validateInput(actorId, input, true);
    try {
      // Hash before the transaction. scrypt is slow, and a remote database cannot wait for it.
      const passwordHash = await hashPassword(input.password!);
      const created = await this.prisma.$transaction(
        async (tx) => {
          const user = await tx.user.create({
            data: {
              email: input.email.toLowerCase(),
              passwordHash,
              firstName: input.firstName.trim(),
              lastName: input.lastName.trim(),
              timezone: input.timezone ?? "Africa/Kigali",
              departmentMemberships: {
                create: input.departmentIds.map((departmentId) => ({ departmentId })),
              },
              teamMemberships: { create: input.teamIds.map((teamId) => ({ teamId })) },
            },
          });
          await this.writeRoles(tx, user.id, input.roles);
          return user;
        },
        { timeout: 20_000 },
      );
      await this.audit.record({
        actorId,
        action: "users.create",
        resourceType: "user",
        resourceId: created.id,
        departmentId: input.departmentIds[0] ?? null,
      });
      return this.get(actorId, created.id);
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        throw new ConflictException("A user with this email already exists.");
      }
      throw error;
    }
  }

  async update(actorId: string, userId: string, input: SaveUserInput) {
    const scope = await this.access.departmentScope(actorId, "users.update");
    this.assertDepartmentsInScope(scope, input.departmentIds);
    const existing = await this.loadManageable(actorId, "users.update", userId);
    await this.validateInput(actorId, input, false);
    const holdsPlatformAdmin = existing.roleAssignments.some((assignment) => assignment.role.key === "platform_admin");
    if (holdsPlatformAdmin && !input.roles.some((role) => role.roleKey === "platform_admin")) {
      await this.assertNotLastPlatformAdmin(userId);
    }
    const ledBefore = await this.prisma.team.findMany({ where: { leaderId: userId }, select: { id: true, departmentId: true } });
    // Hash before the transaction. scrypt is slow, and a remote database cannot wait for it.
    const passwordHash = input.password ? await hashPassword(input.password) : undefined;
    const leaveLeadership = ledBefore
      .filter((team) => !input.departmentIds.includes(team.departmentId) || !input.teamIds.includes(team.id))
      .map((team) => team.id);
    await this.prisma.$transaction(
      async (tx) => {
        await tx.user.update({
          where: { id: userId },
          data: {
            email: input.email.toLowerCase(),
            firstName: input.firstName.trim(),
            lastName: input.lastName.trim(),
            timezone: input.timezone ?? existing.timezone,
            ...(passwordHash ? { passwordHash } : {}),
          },
        });
        await tx.departmentMembership.deleteMany({ where: { userId } });
        await tx.teamMembership.deleteMany({ where: { userId } });
        await tx.userRole.deleteMany({ where: { userId } });
        if (input.departmentIds.length > 0) {
          await tx.departmentMembership.createMany({
            data: input.departmentIds.map((departmentId) => ({ userId, departmentId })),
          });
        }
        if (input.teamIds.length > 0) {
          await tx.teamMembership.createMany({
            data: input.teamIds.map((teamId) => ({ userId, teamId })),
          });
        }
        await this.writeRoles(tx, userId, input.roles);
        // Leaving a team or its department ends the person's leadership of it.
        if (leaveLeadership.length > 0) {
          await tx.team.updateMany({ where: { id: { in: leaveLeadership } }, data: { leaderId: null } });
        }
        // The form cannot assign Team Lead. Only people who still lead a team need that role restored.
        const stillLeadDepartments = [
          ...new Set(ledBefore.filter((team) => !leaveLeadership.includes(team.id)).map((team) => team.departmentId)),
        ];
        if (stillLeadDepartments.length > 0) {
          await syncLeadRoles(tx, userId, stillLeadDepartments);
        }
      },
      { timeout: 20_000 },
    );
    // Roles and memberships were rewritten: the next request must see them.
    this.access.invalidate();
    const credentialsChanged = Boolean(input.password) || input.email.toLowerCase() !== existing.email;
    if (credentialsChanged) await this.sessions.endAll(userId);
    await this.audit.record({
      actorId,
      action: "users.update",
      resourceType: "user",
      resourceId: userId,
      metadata: { rolesChanged: true, passwordChanged: Boolean(input.password), emailChanged: input.email.toLowerCase() !== existing.email },
    });
    return this.get(actorId, userId);
  }

  async deactivate(actorId: string, userId: string) {
    if (actorId === userId) {
      throw new UnprocessableEntityException("You cannot deactivate your own account.");
    }
    await this.loadManageable(actorId, "users.deactivate", userId);
    await this.assertNotLastPlatformAdmin(userId);
    await this.prisma.user.update({
      where: { id: userId },
      data: { status: AccountStatus.DEACTIVATED, deactivatedAt: new Date() },
    });
    await this.sessions.endAll(userId);
    this.access.invalidate(userId);
    await this.audit.record({
      actorId,
      action: "users.deactivate",
      resourceType: "user",
      resourceId: userId,
    });
    return { message: "User deactivated.", data: { id: userId, status: AccountStatus.DEACTIVATED } };
  }

  async reactivate(actorId: string, userId: string) {
    const target = await this.loadManageable(actorId, "users.deactivate", userId);
    if (target.status === AccountStatus.ACTIVE) {
      return { message: "User is already active.", data: { id: userId, status: AccountStatus.ACTIVE } };
    }
    await this.prisma.user.update({ where: { id: userId }, data: { status: AccountStatus.ACTIVE, deactivatedAt: null } });
    this.access.invalidate(userId);
    await this.audit.record({ actorId, action: "users.reactivate", resourceType: "user", resourceId: userId });
    return { message: "User reactivated.", data: { id: userId, status: AccountStatus.ACTIVE } };
  }

  /**
   * Permanent removal is for accounts created by mistake. A person who has done anything in the
   * platform is part of its history, so the account must be deactivated instead.
   */
  async remove(actorId: string, userId: string) {
    if (actorId === userId) {
      throw new UnprocessableEntityException("You cannot delete your own account.");
    }
    const target = await this.loadManageable(actorId, "users.delete", userId);
    await this.assertNotLastPlatformAdmin(target.id);
    await this.sessions.endAll(userId);
    try {
      await this.prisma.$transaction(async (tx) => {
        await tx.team.updateMany({ where: { leaderId: userId }, data: { leaderId: null } });
        await tx.session.deleteMany({ where: { userId } });
        await tx.passwordReset.deleteMany({ where: { userId } });
        await tx.notification.deleteMany({ where: { userId } });
        await tx.notificationPreference.deleteMany({ where: { userId } });
        await tx.projectMember.deleteMany({ where: { userId } });
        await tx.meetingParticipant.deleteMany({ where: { userId } });
        await tx.userRole.deleteMany({ where: { userId } });
        await tx.teamMembership.deleteMany({ where: { userId } });
        await tx.departmentMembership.deleteMany({ where: { userId } });
        await tx.user.delete({ where: { id: userId } });
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2003") {
        throw new ConflictException("This person has work, comments, meetings, or other history. Deactivate the account instead.");
      }
      throw error;
    }
    this.access.invalidate();
    await this.audit.record({
      actorId,
      action: "users.delete",
      resourceType: "user",
      resourceId: userId,
      metadata: { email: target.email },
    });
    return { message: "User deleted.", data: { id: userId } };
  }

  private async loadManageable(actorId: string, permission: string, userId: string) {
    const scope = await this.access.departmentScope(actorId, permission);
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      include: { departmentMemberships: true, roleAssignments: { include: { role: true } } },
    });
    if (!user || (scope !== "all" && !user.departmentMemberships.some((membership) => scope.includes(membership.departmentId)))) {
      throw new NotFoundException("User not found.");
    }
    if (scope !== "all" && user.roleAssignments.some((assignment) => assignment.role.key === "platform_admin")) {
      throw new ForbiddenException("Only a platform administrator can change a platform administrator.");
    }
    return user;
  }

  private async assertNotLastPlatformAdmin(userId: string) {
    const holds = await this.prisma.userRole.count({ where: { userId, role: { key: "platform_admin" } } });
    if (holds === 0) return;
    const others = await this.prisma.user.count({
      where: { id: { not: userId }, status: AccountStatus.ACTIVE, roleAssignments: { some: { role: { key: "platform_admin" } } } },
    });
    if (others === 0) {
      throw new UnprocessableEntityException("This is the only active platform administrator. Make someone else an administrator first.");
    }
  }

  private assertDepartmentsInScope(scope: string[] | "all", departmentIds: string[]) {
    if (scope !== "all" && departmentIds.some((id) => !scope.includes(id))) {
      throw new ForbiddenException("You cannot manage users outside your departments.");
    }
  }

  private async validateInput(actorId: string, input: SaveUserInput, passwordRequired: boolean) {
    const errors: Record<string, string[]> = {};
    if (passwordRequired || input.password) {
      const password = passwordErrors(input.password ?? "");
      if (password.length > 0) {
        errors.password = password;
      }
    }
    if (input.departmentIds.length === 0) {
      errors.departmentIds = ["Select at least one department."];
    }
    const departments = await this.prisma.department.findMany({ where: { id: { in: input.departmentIds } } });
    if (departments.length !== input.departmentIds.length) {
      errors.departmentIds = ["One or more departments do not exist."];
    }
    const teams = await this.prisma.team.findMany({ where: { id: { in: input.teamIds } } });
    if (teams.length !== input.teamIds.length || teams.some((team) => !input.departmentIds.includes(team.departmentId))) {
      errors.teamIds = ["Teams must belong to the selected departments."];
    }
    const actorGrants = await this.access.grantsFor(actorId);
    const actorIsPlatform = actorGrants.some((grant) => grant.permission === "roles.assign" && !grant.departmentId);
    for (const role of input.roles) {
      if (role.roleKey === "platform_admin" && !actorIsPlatform) {
        errors.roles = ["Only a platform administrator can assign the platform admin role."];
      }
      if (role.roleKey !== "platform_admin" && !role.departmentId) {
        errors.roles = ["Department roles must include a department."];
      }
      if (role.departmentId && !input.departmentIds.includes(role.departmentId)) {
        errors.roles = ["Role department must be one of the user's departments."];
      }
    }
    if (Object.keys(errors).length > 0) {
      throw new UnprocessableEntityException({ message: "Validation failed.", errors });
    }
  }

  private async writeRoles(tx: Prisma.TransactionClient, userId: string, roles: RoleAssignmentInput[]) {
    if (roles.length === 0) return;
    const keys = [...new Set(roles.map((role) => role.roleKey))];
    const records = await tx.role.findMany({ where: { key: { in: keys } } });
    const byKey = new Map(records.map((record) => [record.key, record.id]));
    for (const key of keys) {
      if (!byKey.has(key)) {
        throw new UnprocessableEntityException({
          message: "Validation failed.",
          errors: { roles: [`Unknown role ${key}.`] },
        });
      }
    }
    await tx.userRole.createMany({
      data: roles.map((role) => ({
        userId,
        roleId: byKey.get(role.roleKey)!,
        departmentId: role.departmentId ?? null,
        teamId: role.teamId ?? null,
      })),
    });
  }
}

const userSelect = {
  id: true,
  email: true,
  firstName: true,
  lastName: true,
  status: true,
  timezone: true,
  createdAt: true,
  updatedAt: true,
  deactivatedAt: true,
  departmentMemberships: {
    select: { departmentId: true, department: { select: { id: true, name: true, code: true } } },
  },
  teamMemberships: { select: { teamId: true, team: { select: { id: true, name: true, departmentId: true } } } },
  roleAssignments: {
    select: {
      departmentId: true,
      teamId: true,
      role: { select: { key: true, name: true } },
    },
  },
} satisfies Prisma.UserSelect;
