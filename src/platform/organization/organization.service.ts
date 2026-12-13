import { ConflictException, Injectable, NotFoundException, UnprocessableEntityException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { PrismaService } from "../../database/prisma.service";
import { AccessService } from "../access/access.service";
import { AuditService } from "../audit/audit.service";
import { syncLeadRole } from "./team-leads";

const memberPerson = { id: true, firstName: true, lastName: true, email: true, status: true } as const;

export interface AuditFilters {
  page?: number;
  limit?: number;
  action?: string;
  actorId?: string;
  resourceType?: string;
  departmentId?: string;
  from?: string;
  to?: string;
}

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
      include: {
        department: { select: { id: true, name: true, code: true } },
        leader: { select: { id: true, firstName: true, lastName: true } },
        _count: { select: { memberships: true } },
      },
    });
    return { message: "Teams retrieved.", data: teams };
  }

  async getTeam(actorId: string, id: string) {
    const team = await this.loadTeam(id);
    await this.access.assert(actorId, "teams.view", { departmentId: team.departmentId });
    return { message: "Team retrieved.", data: this.presentTeam(team) };
  }

  async addMember(actorId: string, teamId: string, userId: string) {
    const team = await this.loadTeam(teamId);
    await this.access.assert(actorId, "teams.manage", { departmentId: team.departmentId });
    await this.assertInDepartment(userId, team.departmentId, "The person must be an active member of the team's department.");
    const member = await this.prisma.teamMembership.upsert({
      where: { userId_teamId: { userId, teamId } },
      update: {},
      create: { userId, teamId },
      include: { user: { select: memberPerson } },
    });
    this.access.invalidate();
    await this.audit.record({
      actorId,
      action: "teams.member_added",
      resourceType: "team",
      resourceId: teamId,
      departmentId: team.departmentId,
      metadata: { userId },
    });
    return { message: "Team member added.", data: member.user };
  }

  async removeMember(actorId: string, teamId: string, userId: string) {
    const team = await this.loadTeam(teamId);
    await this.access.assert(actorId, "teams.manage", { departmentId: team.departmentId });
    if (team.leaderId === userId) {
      throw new UnprocessableEntityException("The team lead cannot be removed. Choose a new lead first.");
    }
    const removed = await this.prisma.teamMembership.deleteMany({ where: { teamId, userId } });
    if (removed.count === 0) {
      throw new NotFoundException("That person is not a member of this team.");
    }
    this.access.invalidate();
    await this.audit.record({
      actorId,
      action: "teams.member_removed",
      resourceType: "team",
      resourceId: teamId,
      departmentId: team.departmentId,
      metadata: { userId },
    });
    return { message: "Team member removed.", data: { userId } };
  }

  async deleteDepartment(actorId: string, id: string) {
    await this.access.assert(actorId, "departments.manage");
    const department = await this.prisma.department.findUnique({
      where: { id },
      include: { _count: { select: { teams: true, memberships: true, projects: true, meetings: true, files: true } } },
    });
    if (!department) {
      throw new NotFoundException("Department not found.");
    }
    const used = Object.entries(department._count).filter(([, count]) => count > 0).map(([name, count]) => `${count} ${name === "memberships" ? "people" : name}`);
    if (used.length > 0) {
      throw new ConflictException(`This department still has ${used.join(", ")}. Move or remove them first.`);
    }
    await this.prisma.$transaction(async (tx) => {
      await tx.userRole.deleteMany({ where: { departmentId: id } });
      await tx.department.delete({ where: { id } });
    });
    this.access.invalidate();
    await this.audit.record({ actorId, action: "departments.delete", resourceType: "department", resourceId: id, metadata: { code: department.code } });
    return { message: "Department deleted.", data: { id } };
  }

  async createTeam(actorId: string, input: { departmentId: string; name: string; description?: string; leaderId?: string | null }) {
    await this.access.assert(actorId, "teams.manage", { departmentId: input.departmentId });
    const department = await this.prisma.department.findUnique({ where: { id: input.departmentId } });
    if (!department) {
      throw new NotFoundException("Department not found.");
    }
    if (input.leaderId) await this.assertCanLead(input.leaderId, input.departmentId);
    try {
      const team = await this.prisma.$transaction(async (tx) => {
        const created = await tx.team.create({
          data: {
            departmentId: input.departmentId,
            name: input.name.trim(),
            description: input.description?.trim() || null,
            leaderId: input.leaderId ?? null,
          },
        });
        if (input.leaderId) await this.seatLeader(tx, input.leaderId, created.id, input.departmentId);
        return created;
      });
      this.access.invalidate();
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

  async updateTeam(actorId: string, id: string, input: { name: string; description?: string; leaderId?: string | null }) {
    const team = await this.prisma.team.findUnique({ where: { id } });
    if (!team) {
      throw new NotFoundException("Team not found.");
    }
    await this.access.assert(actorId, "teams.manage", { departmentId: team.departmentId });
    const changesLeader = input.leaderId !== undefined && input.leaderId !== team.leaderId;
    if (changesLeader && input.leaderId) await this.assertCanLead(input.leaderId, team.departmentId);
    try {
      const updated = await this.prisma.$transaction(async (tx) => {
        const result = await tx.team.update({
          where: { id },
          data: {
            name: input.name.trim(),
            description: input.description?.trim() || null,
            ...(changesLeader ? { leaderId: input.leaderId ?? null } : {}),
          },
        });
        if (changesLeader) {
          if (input.leaderId) await this.seatLeader(tx, input.leaderId, id, team.departmentId);
          if (team.leaderId) await syncLeadRole(tx, team.leaderId, team.departmentId);
        }
        return result;
      });
      this.access.invalidate();
      await this.audit.record({ actorId, action: "teams.update", resourceType: "team", resourceId: id, departmentId: team.departmentId, metadata: { leaderChanged: changesLeader } });
      return { message: "Team updated.", data: updated };
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        throw new ConflictException("A team with this name already exists in the department.");
      }
      throw error;
    }
  }

  async deleteTeam(actorId: string, id: string) {
    const team = await this.prisma.team.findUnique({ where: { id }, include: { _count: { select: { meetings: true } } } });
    if (!team) {
      throw new NotFoundException("Team not found.");
    }
    await this.access.assert(actorId, "teams.manage", { departmentId: team.departmentId });
    if (team._count.meetings > 0) {
      throw new ConflictException(`This team is linked to ${team._count.meetings} meeting(s). It cannot be deleted.`);
    }
    await this.prisma.$transaction(async (tx) => {
      await tx.userRole.deleteMany({ where: { teamId: id } });
      await tx.teamMembership.deleteMany({ where: { teamId: id } });
      await tx.team.delete({ where: { id } });
      if (team.leaderId) await syncLeadRole(tx, team.leaderId, team.departmentId);
    });
    this.access.invalidate();
    await this.audit.record({ actorId, action: "teams.delete", resourceType: "team", resourceId: id, departmentId: team.departmentId, metadata: { name: team.name } });
    return { message: "Team deleted.", data: { id } };
  }

  private async loadTeam(id: string) {
    const team = await this.prisma.team.findUnique({
      where: { id },
      include: {
        department: { select: { id: true, name: true, code: true } },
        leader: { select: { id: true, firstName: true, lastName: true } },
        memberships: { include: { user: { select: memberPerson } }, orderBy: { user: { lastName: "asc" } } },
        _count: { select: { memberships: true } },
      },
    });
    if (!team) throw new NotFoundException("Team not found.");
    return team;
  }

  private presentTeam(team: Awaited<ReturnType<OrganizationService["loadTeam"]>>) {
    return {
      id: team.id,
      name: team.name,
      description: team.description,
      departmentId: team.departmentId,
      leaderId: team.leaderId,
      leader: team.leader,
      department: team.department,
      _count: team._count,
      members: team.memberships.map((membership) => membership.user),
    };
  }

  private async assertCanLead(userId: string, departmentId: string) {
    const member = await this.prisma.user.findFirst({
      where: { id: userId, status: "ACTIVE", departmentMemberships: { some: { departmentId } } },
      select: { id: true },
    });
    if (!member) {
      throw new UnprocessableEntityException({ message: "Validation failed.", errors: { leaderId: ["The leader must be an active member of the team's department."] } });
    }
  }

  private async assertInDepartment(userId: string, departmentId: string, message: string) {
    const member = await this.prisma.user.findFirst({
      where: { id: userId, status: "ACTIVE", departmentMemberships: { some: { departmentId } } },
      select: { id: true },
    });
    if (!member) {
      throw new UnprocessableEntityException(message);
    }
  }

  private async seatLeader(tx: Prisma.TransactionClient, userId: string, teamId: string, departmentId: string) {
    await tx.teamMembership.upsert({
      where: { userId_teamId: { userId, teamId } },
      update: {},
      create: { userId, teamId },
    });
    await syncLeadRole(tx, userId, departmentId);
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

  async listAudit(actorId: string, query: AuditFilters = {}) {
    const scope = await this.access.departmentScope(actorId, "audit.view");
    const safePage = Math.max(1, query.page ?? 1);
    const safeLimit = Math.min(100, Math.max(1, query.limit ?? 20));
    const created = {
      ...(query.from ? { gte: new Date(query.from) } : {}),
      ...(query.to ? { lte: new Date(query.to) } : {}),
    };
    const departmentId = query.departmentId && (scope === "all" || scope.includes(query.departmentId)) ? query.departmentId : undefined;
    if (query.departmentId && !departmentId) {
      return { message: "Audit log retrieved.", data: [], pagination: { page: 1, limit: safeLimit, total: 0, totalPages: 1 } };
    }
    const where: Prisma.AuditLogWhereInput = {
      ...(departmentId ? { departmentId } : scope === "all" ? {} : { departmentId: { in: scope } }),
      ...(query.action ? { action: query.action.endsWith(".") ? { startsWith: query.action } : query.action } : {}),
      ...(query.actorId ? { actorId: query.actorId } : {}),
      ...(query.resourceType ? { resourceType: query.resourceType } : {}),
      ...(Object.keys(created).length > 0 ? { createdAt: created } : {}),
    };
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
