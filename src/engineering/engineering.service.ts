import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from "@nestjs/common";
import { Prisma, WorkKind, WorkStatus } from "@prisma/client";
import { PrismaService } from "../database/prisma.service";
import { AccessGrant, grantAllows } from "../platform/access/catalog";
import { CollaborationService } from "../collaboration/collaboration.service";
import { AccessService } from "../platform/access/access.service";
import { AuditService } from "../platform/audit/audit.service";

const TASK_STATUSES: WorkStatus[] = ["BACKLOG", "TODO", "IN_PROGRESS", "IN_REVIEW", "DONE", "BLOCKED"];
const BUG_STATUSES: WorkStatus[] = ["REPORTED", "CONFIRMED", "IN_PROGRESS", "IN_REVIEW", "RESOLVED", "CLOSED", "BLOCKED"];

@Injectable()
export class EngineeringService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: AccessService,
    private readonly audit: AuditService,
    private readonly collaboration: CollaborationService,
  ) {}

  async listProjects(actorId: string) {
    const scope = await this.access.departmentScope(actorId, "projects.view");
    const projects = await this.prisma.project.findMany({
      where: scope === "all" ? {} : { departmentId: { in: scope } },
      orderBy: { name: "asc" },
      include: {
        owner: { select: { id: true, firstName: true, lastName: true } },
        department: { select: { id: true, name: true, code: true } },
        _count: { select: { items: true, members: true } },
      },
    });
    return { message: "Projects retrieved.", data: projects };
  }

  async createProject(actorId: string, input: {
    departmentId: string;
    key: string;
    name: string;
    description?: string;
    priority?: "CRITICAL" | "HIGH" | "MEDIUM" | "LOW";
    ownerId: string;
    startDate?: string;
    targetDate?: string;
  }) {
    await this.access.assert(actorId, "projects.create", { departmentId: input.departmentId });
    const key = input.key.trim().toUpperCase();
    try {
      const project = await this.prisma.project.create({
        data: {
          departmentId: input.departmentId,
          key,
          name: input.name.trim(),
          description: input.description?.trim() || null,
          priority: input.priority ?? "MEDIUM",
          ownerId: input.ownerId,
          createdById: actorId,
          startDate: input.startDate ? new Date(input.startDate) : null,
          targetDate: input.targetDate ? new Date(input.targetDate) : null,
          members: { create: { userId: input.ownerId, role: "OWNER" } },
        },
      });
      await this.audit.record({
        actorId,
        action: "projects.create",
        resourceType: "project",
        resourceId: project.id,
        departmentId: input.departmentId,
      });
      return { message: "Project created.", data: project };
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        throw new ConflictException("A project with this key already exists in the department.");
      }
      throw error;
    }
  }

  async updateProject(actorId: string, projectId: string, input: {
    name?: string;
    description?: string;
    status?: "PLANNING" | "ACTIVE" | "ON_HOLD" | "COMPLETED" | "ARCHIVED";
    priority?: "CRITICAL" | "HIGH" | "MEDIUM" | "LOW";
    ownerId?: string;
    startDate?: string | null;
    targetDate?: string | null;
  }) {
    const project = await this.requireProject(projectId);
    await this.access.assert(actorId, "projects.update", { departmentId: project.departmentId });
    const updated = await this.prisma.project.update({
      where: { id: projectId },
      data: {
        name: input.name?.trim(),
        description: input.description?.trim(),
        status: input.status,
        priority: input.priority,
        ownerId: input.ownerId,
        startDate: input.startDate === undefined ? undefined : input.startDate ? new Date(input.startDate) : null,
        targetDate: input.targetDate === undefined ? undefined : input.targetDate ? new Date(input.targetDate) : null,
      },
    });
    await this.audit.record({
      actorId,
      action: "projects.update",
      resourceType: "project",
      resourceId: projectId,
      departmentId: project.departmentId,
      metadata: { status: input.status },
    });
    return { message: "Project updated.", data: updated };
  }

  async addMember(actorId: string, projectId: string, userId: string) {
    const project = await this.requireProject(projectId);
    await this.access.assert(actorId, "projects.manage_members", { departmentId: project.departmentId });
    const member = await this.prisma.projectMember.upsert({
      where: { projectId_userId: { projectId, userId } },
      update: {},
      create: { projectId, userId, role: "MEMBER" },
    });
    return { message: "Project member added.", data: member };
  }

  async listWork(actorId: string, query: {
    projectId?: string;
    kind?: WorkKind;
    status?: WorkStatus;
    assigneeId?: string;
    search?: string;
    backlog?: boolean;
    mine?: boolean;
  }) {
    const scope = await this.access.departmentScope(actorId, "tasks.view");
    const items = await this.prisma.workItem.findMany({
      where: {
        ...(scope === "all" ? {} : { project: { departmentId: { in: scope } } }),
        ...(query.projectId ? { projectId: query.projectId } : {}),
        ...(query.kind ? { kind: query.kind } : {}),
        ...(query.status ? { status: query.status } : {}),
        ...(query.backlog ? { status: "BACKLOG" } : {}),
        ...(query.assigneeId ? { assigneeId: query.assigneeId } : {}),
        ...(query.mine ? { assigneeId: actorId } : {}),
        ...(query.search ? { title: { contains: query.search, mode: "insensitive" } } : {}),
      },
      orderBy: [{ rank: "asc" }, { updatedAt: "desc" }],
      include: workInclude,
    });
    return { message: "Work items retrieved.", data: items.map(presentWork) };
  }

  async createWork(actorId: string, input: {
    projectId: string;
    kind: WorkKind;
    title: string;
    description?: string;
    workType?: "FEATURE" | "IMPROVEMENT" | "BUG_FIX" | "TECHNICAL_DEBT" | "RESEARCH" | "MAINTENANCE" | "GENERAL";
    priority?: "CRITICAL" | "HIGH" | "MEDIUM" | "LOW";
    severity?: "CRITICAL" | "MAJOR" | "MINOR" | "TRIVIAL";
    complexity?: number;
    assigneeId?: string;
    dueDate?: string;
    stepsToReproduce?: string;
    expectedBehavior?: string;
    actualBehavior?: string;
    environment?: string;
  }) {
    const permission = input.kind === "BUG" ? "bugs.create" : "tasks.create";
    const project = await this.requireProject(input.projectId);
    await this.access.assert(actorId, permission, { departmentId: project.departmentId });
    const item = await this.prisma.$transaction(async (tx: Prisma.TransactionClient) => {
      const current = await tx.project.update({
        where: { id: project.id },
        data: { nextNumber: { increment: 1 } },
      });
      return tx.workItem.create({
        data: {
          projectId: project.id,
          number: current.nextNumber - 1,
          kind: input.kind,
          title: input.title.trim(),
          description: input.description?.trim() || null,
          workType: input.workType ?? (input.kind === "BUG" ? "BUG_FIX" : "GENERAL"),
          status: input.kind === "BUG" ? "REPORTED" : "BACKLOG",
          priority: input.priority ?? "MEDIUM",
          severity: input.severity,
          complexity: input.complexity ?? 2,
          assigneeId: input.assigneeId,
          reporterId: actorId,
          dueDate: input.dueDate ? new Date(input.dueDate) : null,
          stepsToReproduce: input.stepsToReproduce,
          expectedBehavior: input.expectedBehavior,
          actualBehavior: input.actualBehavior,
          environment: input.environment,
        },
        include: workInclude,
      });
    });
    await this.prisma.activity.create({
      data: { workItemId: item.id, projectId: project.id, actorId, message: "Created this work item." },
    });
    return { message: "Work item created.", data: presentWork(item) };
  }

  async updateWork(actorId: string, id: string, input: {
    title?: string;
    description?: string;
    status?: WorkStatus;
    priority?: "CRITICAL" | "HIGH" | "MEDIUM" | "LOW";
    assigneeId?: string | null;
    dueDate?: string | null;
    complexity?: number;
    rank?: number;
    resolution?: "NONE" | "FIXED" | "INVALID" | "DUPLICATE";
  }) {
    const item = await this.prisma.workItem.findUnique({ where: { id }, include: { project: true } });
    if (!item) {
      throw new NotFoundException("Work item not found.");
    }
    const grants = await this.access.grantsFor(actorId);
    this.assertWorkUpdate(grants, actorId, item);
    if (input.status) {
      const allowed = item.kind === "BUG" ? BUG_STATUSES : TASK_STATUSES;
      if (!allowed.includes(input.status)) {
        throw new UnprocessableEntityException("That status is not valid for this work item.");
      }
    }
    if (input.assigneeId !== undefined) {
      if (!grantAllows(grants, "tasks.assign", { departmentId: item.project.departmentId })) {
        throw new ForbiddenException("You do not have permission to assign this work.");
      }
    }
    const complete = new Set(["DONE", "RESOLVED", "CLOSED"]);
    const completedAt =
      input.status === undefined
        ? undefined
        : complete.has(input.status)
          ? item.completedAt ?? new Date()
          : null;
    const updated = await this.prisma.workItem.update({
      where: { id },
      data: {
        title: input.title?.trim(),
        description: input.description?.trim(),
        status: input.status,
        priority: input.priority,
        assigneeId: input.assigneeId,
        complexity: input.complexity,
        rank: input.rank,
        resolution: input.resolution,
        completedAt,
        dueDate: input.dueDate === undefined ? undefined : input.dueDate ? new Date(input.dueDate) : null,
      },
      include: workInclude,
    });
    const changes: string[] = [];
    if (input.status && input.status !== item.status) changes.push(`Status changed to ${input.status}.`);
    if (input.assigneeId !== undefined && input.assigneeId !== item.assigneeId) changes.push("Assignment changed.");
    if (changes.length > 0) {
      await this.prisma.activity.create({
        data: { workItemId: id, projectId: item.projectId, actorId, message: changes.join(" ") },
      });
    }
    if (input.status && input.status !== item.status) {
      await this.collaboration.syncLinkedRequirements(id);
    }
    if (input.assigneeId && input.assigneeId !== item.assigneeId) {
      await this.collaboration.notify(input.assigneeId, "Work was assigned to you", item.title, "work", id);
    }
    return { message: "Work item updated.", data: presentWork(updated) };
  }

  async addDependency(actorId: string, id: string, dependsOnId: string) {
    if (id === dependsOnId) {
      throw new UnprocessableEntityException("A work item cannot depend on itself.");
    }
    const item = await this.prisma.workItem.findUnique({ where: { id }, include: { project: true } });
    const dependency = await this.prisma.workItem.findUnique({ where: { id: dependsOnId } });
    if (!item || !dependency || dependency.projectId !== item.projectId) {
      throw new NotFoundException("Both work items must belong to the same project.");
    }
    const grants = await this.access.grantsFor(actorId);
    this.assertWorkUpdate(grants, actorId, item);
    const record = await this.prisma.workDependency.create({ data: { workItemId: id, dependsOnId } });
    return { message: "Dependency recorded.", data: record };
  }

  async comment(actorId: string, id: string, body: string) {
    const item = await this.prisma.workItem.findUnique({ where: { id }, include: { project: true } });
    if (!item) {
      throw new NotFoundException("Work item not found.");
    }
    await this.access.assert(actorId, "comments.create", { departmentId: item.project.departmentId });
    const comment = await this.prisma.comment.create({
      data: { workItemId: id, authorId: actorId, body: body.trim() },
      include: { author: { select: { id: true, firstName: true, lastName: true } } },
    });
    await this.prisma.activity.create({
      data: { workItemId: id, projectId: item.projectId, actorId, message: "Added a comment." },
    });
    return { message: "Comment added.", data: comment };
  }

  private async requireProject(id: string) {
    const project = await this.prisma.project.findUnique({ where: { id } });
    if (!project) {
      throw new NotFoundException("Project not found.");
    }
    return project;
  }

  private assertWorkUpdate(
    grants: AccessGrant[],
    actorId: string,
    item: { assigneeId: string | null; reporterId: string; project: { departmentId: string } },
  ) {
    const departmentId = item.project.departmentId;
    const canManage = grantAllows(grants, "tasks.assign", { departmentId }) || grantAllows(grants, "projects.update", { departmentId });
    const involved = item.assigneeId === actorId || item.reporterId === actorId;
    const canUpdate = grantAllows(grants, "tasks.update", { departmentId }) || grantAllows(grants, "bugs.update", { departmentId });
    if (canManage || (canUpdate && involved)) {
      return;
    }
    throw new ForbiddenException("You do not have permission to update this work item.");
  }
}

const workInclude = {
  project: { select: { id: true, key: true, name: true, departmentId: true } },
  assignee: { select: { id: true, firstName: true, lastName: true } },
  reporter: { select: { id: true, firstName: true, lastName: true } },
} satisfies Prisma.WorkItemInclude;

function presentWork(item: {
  id: string;
  number: number;
  project: { key: string };
  [key: string]: unknown;
}) {
  return { ...item, reference: `${item.project.key}-${item.number}` };
}
