import { ConflictException, ForbiddenException, Injectable, NotFoundException, UnprocessableEntityException } from "@nestjs/common";
import { AccountStatus, Prisma } from "@prisma/client";
import { PrismaService } from "../../database/prisma.service";
import { AccessService } from "../access/access.service";
import { AuditService } from "../audit/audit.service";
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
      const created = await this.prisma.$transaction(async (tx) => {
        const user = await tx.user.create({
          data: {
            email: input.email.toLowerCase(),
            passwordHash: await hashPassword(input.password!),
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
      });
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
    const existing = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!existing) {
      throw new NotFoundException("User not found.");
    }
    await this.validateInput(actorId, input, false);
    await this.prisma.$transaction(async (tx) => {
      await tx.user.update({
        where: { id: userId },
        data: {
          email: input.email.toLowerCase(),
          firstName: input.firstName.trim(),
          lastName: input.lastName.trim(),
          timezone: input.timezone ?? existing.timezone,
          ...(input.password ? { passwordHash: await hashPassword(input.password) } : {}),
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
    });
    if (input.password) {
      await this.prisma.session.deleteMany({ where: { userId } });
    }
    await this.prisma.session.deleteMany({ where: { userId } });
    await this.audit.record({
      actorId,
      action: "users.update",
      resourceType: "user",
      resourceId: userId,
      metadata: { rolesChanged: true },
    });
    return this.get(actorId, userId);
  }

  async deactivate(actorId: string, userId: string) {
    const scope = await this.access.departmentScope(actorId, "users.deactivate");
    if (actorId === userId) {
      throw new UnprocessableEntityException("You cannot deactivate your own account.");
    }
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      include: { departmentMemberships: true },
    });
    if (!user) {
      throw new NotFoundException("User not found.");
    }
    if (
      scope !== "all" &&
      !user.departmentMemberships.some((membership) => scope.includes(membership.departmentId))
    ) {
      throw new NotFoundException("User not found.");
    }
    await this.prisma.user.update({
      where: { id: userId },
      data: { status: AccountStatus.DEACTIVATED, deactivatedAt: new Date() },
    });
    await this.prisma.session.deleteMany({ where: { userId } });
    await this.audit.record({
      actorId,
      action: "users.deactivate",
      resourceType: "user",
      resourceId: userId,
    });
    return { message: "User deactivated.", data: { id: userId, status: AccountStatus.DEACTIVATED } };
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
      if (role.roleKey !== "platform_admin" && role.roleKey !== "management" && !role.departmentId) {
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
    for (const role of roles) {
      const record = await tx.role.findUnique({ where: { key: role.roleKey } });
      if (!record) {
        throw new UnprocessableEntityException({
          message: "Validation failed.",
          errors: { roles: [`Unknown role ${role.roleKey}.`] },
        });
      }
      await tx.userRole.create({
        data: {
          userId,
          roleId: record.id,
          departmentId: role.departmentId ?? null,
          teamId: role.teamId ?? null,
        },
      });
    }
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
