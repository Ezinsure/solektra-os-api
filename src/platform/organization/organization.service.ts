import { ConflictException, Injectable, NotFoundException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { PrismaService } from "../../database/prisma.service";
import { AccessService } from "../access/access.service";
import { AuditService } from "../audit/audit.service";

@Injectable()
export class OrganizationService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: AccessService,
    private readonly audit: AuditService,
  ) {}

  async organization() {
    const organization = await this.prisma.organization.findFirst({ orderBy: { createdAt: "asc" } });
    if (!organization) {
      throw new NotFoundException("Organization is not configured.");
    }
    return { message: "Organization retrieved.", data: organization };
  }

  async listDepartments(actorId: string) {
    const scope = await this.access.departmentScope(actorId, "departments.view");
    const departments = await this.prisma.department.findMany({
      where: scope === "all" ? {} : { id: { in: scope } },
      orderBy: { name: "asc" },
      include: { _count: { select: { memberships: true, teams: true } } },
    });
    return { message: "Departments retrieved.", data: departments };
  }

  async createDepartment(actorId: string, input: { name: string; code: string; description?: string }) {
    await this.access.assert(actorId, "departments.manage");
    const organization = await this.prisma.organization.findFirstOrThrow();
    try {
      const department = await this.prisma.department.create({
        data: {
          organizationId: organization.id,
          name: input.name.trim(),
          code: input.code.trim().toUpperCase(),
          description: input.description?.trim() || null,
        },
      });
      await this.audit.record({
        actorId,
        action: "departments.create",
        resourceType: "department",
        resourceId: department.id,
        departmentId: department.id,
      });
      return { message: "Department created.", data: department };
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        throw new ConflictException("A department with this code already exists.");
      }
      throw error;
    }
  }

  async updateDepartment(actorId: string, id: string, input: { name: string; description?: string }) {
    await this.access.assert(actorId, "departments.manage", { departmentId: id });
    const existing = await this.prisma.department.findUnique({ where: { id } });
    if (!existing) {
      throw new NotFoundException("Department not found.");
    }
    const department = await this.prisma.department.update({
      where: { id },
      data: { name: input.name.trim(), description: input.description?.trim() || null },
    });
    await this.audit.record({
      actorId,
      action: "departments.update",
      resourceType: "department",
      resourceId: id,
      departmentId: id,
    });
    return { message: "Department updated.", data: department };
  }

  async listTeams(actorId: string, departmentId?: string) {
    const scope = await this.access.departmentScope(actorId, "teams.view");
    const teams = await this.prisma.team.findMany({
      where: {
        ...(departmentId ? { departmentId } : {}),
        ...(scope === "all" ? {} : { departmentId: { in: scope } }),
      },
      orderBy: { name: "asc" },
      include: { department: { select: { id: true, name: true, code: true } }, _count: { select: { memberships: true } } },
    });
    return { message: "Teams retrieved.", data: teams };
  }

  async createTeam(actorId: string, input: { departmentId: string; name: string; description?: string }) {
    await this.access.assert(actorId, "teams.manage", { departmentId: input.departmentId });
    const department = await this.prisma.department.findUnique({ where: { id: input.departmentId } });
    if (!department) {
      throw new NotFoundException("Department not found.");
    }
    try {
      const team = await this.prisma.team.create({
        data: {
          departmentId: input.departmentId,
          name: input.name.trim(),
          description: input.description?.trim() || null,
        },
      });
      await this.audit.record({
        actorId,
        action: "teams.create",
        resourceType: "team",
        resourceId: team.id,
        departmentId: input.departmentId,
      });
      return { message: "Team created.", data: team };
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        throw new ConflictException("A team with this name already exists in the department.");
      }
      throw error;
    }
  }

  async listRoles(actorId: string) {
    await this.access.departmentScope(actorId, "roles.view");
    const roles = await this.prisma.role.findMany({
      orderBy: { name: "asc" },
      include: { permissions: { include: { permission: true } } },
    });
    return {
      message: "Roles retrieved.",
      data: roles.map((role) => ({
        id: role.id,
        key: role.key,
        name: role.name,
        description: role.description,
        permissions: role.permissions.map((link) => link.permission.key),
      })),
    };
  }

  async listAudit(actorId: string, page = 1, limit = 20) {
    const scope = await this.access.departmentScope(actorId, "audit.view");
    const safePage = Math.max(1, page);
    const safeLimit = Math.min(100, Math.max(1, limit));
    const where = scope === "all" ? {} : { departmentId: { in: scope } };
    const total = await this.prisma.auditLog.count({ where });
    const records = await this.prisma.auditLog.findMany({
      where,
      orderBy: { createdAt: "desc" },
      skip: (safePage - 1) * safeLimit,
      take: safeLimit,
      include: { actor: { select: { id: true, firstName: true, lastName: true, email: true } } },
    });
    return {
      message: "Audit log retrieved.",
      data: records,
      pagination: { page: safePage, limit: safeLimit, total, totalPages: Math.max(1, Math.ceil(total / safeLimit)) },
    };
  }
}
