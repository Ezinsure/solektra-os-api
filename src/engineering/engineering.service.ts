import {
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  UnprocessableEntityException,
} from "@nestjs/common";
import { Prisma, WorkStatus } from "@prisma/client";
import { NotificationsService } from "../notifications/notifications.service";
import { pageInfo, pageWindow, PageQueryDto } from "../common/pagination";
import { PrismaService } from "../database/prisma.service";
import { AccessService } from "../platform/access/access.service";
import { AccessGrant, grantAllows } from "../platform/access/catalog";
import { AuditService } from "../platform/audit/audit.service";
import { progressPercent } from "../reporting/metrics";
import { kigaliStartOfDay } from "../reporting/time";
import {
  AddMemberDto,
  CreateProjectDto,
  CreateWorkDto,
  ProjectListQueryDto,
  UpdateProjectDto,
  UpdateWorkDto,
  WorkListQueryDto,
} from "./engineering.dto";
import {
  COMPLETE_STATUSES,
  dateKey,
  describeHistory,
  HistoryEntry,
  isComplete,
  planWorkChange,
  WorkChanges,
} from "./work-rules";
import { RANK_GAP } from "./work-rank";

const person = { select: { id: true, firstName: true, lastName: true } } as const;

export const workInclude = {
  project: { select: { id: true, key: true, name: true, departmentId: true } },
  assignee: person,
  reporter: person,
  sourceMeeting: { select: { id: true, title: true } },
  sprint: { select: { id: true, name: true, status: true } },
  _count: { select: { comments: true } },
} satisfies Prisma.WorkItemInclude;

type WorkRecord = Prisma.WorkItemGetPayload<{ include: typeof workInclude }>;

const CONFLICT_MESSAGE = "This work item was changed by someone else. Review the latest version and try again.";

interface Person {
  id: string;
  firstName: string;
  lastName: string;
}

@Injectable()
export class EngineeringService {
  private readonly logger = new Logger(EngineeringService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly access: AccessService,
    private readonly audit: AuditService,
    private readonly notifications: NotificationsService,
  ) {}

  // ---------------------------------------------------------------------------
  // Projects
  // ---------------------------------------------------------------------------

  async listProjects(actorId: string, query: ProjectListQueryDto) {
    const scope = await this.access.departmentScope(actorId, "projects.view");
    const { page, limit, skip, take } = pageWindow(query);
    const where: Prisma.ProjectWhereInput = {
      ...(scope === "all" ? {} : { departmentId: { in: scope } }),
      ...(query.departmentId ? { departmentId: query.departmentId } : {}),
      ...(query.status ? { status: query.status } : {}),
      ...(query.search
        ? {
            OR: [
              { name: { contains: query.search, mode: "insensitive" } },
              { key: { contains: query.search, mode: "insensitive" } },
            ],
          }
        : {}),
    };
    // A department filter can narrow the scope but never widen it.
    if (query.departmentId && scope !== "all" && !scope.includes(query.departmentId)) {
      return { message: "Projects retrieved.", data: [], pagination: pageInfo(page, limit, 0) };
    }
    const sort = query.sort ?? "name";
    const direction = query.order ?? (sort === "createdAt" || sort === "updatedAt" ? "desc" : "asc");
    const [total, projects] = await Promise.all([
      this.prisma.project.count({ where }),
      this.prisma.project.findMany({
        where,
        orderBy: [{ [sort]: direction }, { id: "asc" }],
        skip,
        take,
        include: {
          owner: person,
          department: { select: { id: true, name: true, code: true } },
          _count: { select: { items: true, members: true } },
        },
        relationLoadStrategy: "join",
      }),
    ]);
    const groups =
      projects.length === 0
        ? []
        : await this.prisma.workItem.groupBy({
            by: ["projectId", "status"],
            where: { projectId: { in: projects.map((project) => project.id) } },
            _count: { _all: true },
            _sum: { complexity: true },
          });
    const data = projects.map((project) => ({
      ...project,
      ...summarize(groups.filter((group) => group.projectId === project.id)),
    }));
    return { message: "Projects retrieved.", data, pagination: pageInfo(page, limit, total) };
  }

  /** Small list for pickers: id, key and name only. */
  async projectOptions(actorId: string) {
    const scope = await this.access.departmentScope(actorId, "projects.view");
    const projects = await this.prisma.project.findMany({
      where: {
        status: { not: "ARCHIVED" },
        ...(scope === "all" ? {} : { departmentId: { in: scope } }),
      },
      orderBy: { name: "asc" },
      take: 200,
      select: { id: true, key: true, name: true, departmentId: true },
    });
    return { message: "Project options retrieved.", data: projects };
  }

  async getProject(actorId: string, projectId: string) {
    const project = await this.prisma.project.findUnique({
      where: { id: projectId },
      include: {
        owner: person,
        department: { select: { id: true, name: true, code: true } },
        members: { include: { user: person }, orderBy: { createdAt: "asc" } },
      },
      relationLoadStrategy: "join",
    });
    const grants = await this.access.grantsFor(actorId);
    if (!project || !grantAllows(grants, "projects.view", { departmentId: project.departmentId })) {
      throw new NotFoundException("Project not found.");
    }
    const today = kigaliStartOfDay();
    const [groups, overdue] = await Promise.all([
      this.prisma.workItem.groupBy({
        by: ["status"],
        where: { projectId },
        _count: { _all: true },
        _sum: { complexity: true },
      }),
      this.prisma.workItem.count({
        where: { projectId, status: { notIn: [...COMPLETE_STATUSES] }, dueDate: { lt: today } },
      }),
    ]);
    const { nextNumber: _nextNumber, ...visible } = project;
    return {
      message: "Project retrieved.",
      data: {
        ...visible,
        ...summarize(groups.map((group) => ({ ...group, projectId }))),
        overdueCount: overdue,
        canUpdate: grantAllows(grants, "projects.update", { departmentId: project.departmentId }),
        canManageMembers: grantAllows(grants, "projects.manage_members", { departmentId: project.departmentId }),
      },
    };
  }

  async createProject(actorId: string, input: CreateProjectDto) {
    await this.access.assert(actorId, "projects.create", { departmentId: input.departmentId });
    await this.requireDepartmentMember(input.ownerId, input.departmentId, "The owner must be an active member of the department.");
    const key = input.key.trim().toUpperCase();
    try {
      const project = await this.prisma.project.create({
        data: {
          departmentId: input.departmentId,
          key,
          name: input.name,
          description: input.description || null,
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
        metadata: { key, name: project.name, ownerId: input.ownerId },
      });
      const { nextNumber: _nextNumber, ...visible } = project;
      return { message: "Project created.", data: visible };
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        throw new ConflictException("A project with this key already exists in the department.");
      }
      throw error;
    }
  }

  async updateProject(actorId: string, projectId: string, input: UpdateProjectDto) {
    const project = await this.requireProject(actorId, projectId);
    await this.access.assert(actorId, "projects.update", { departmentId: project.departmentId });
    if (input.ownerId && input.ownerId !== project.ownerId) {
      await this.requireDepartmentMember(input.ownerId, project.departmentId, "The owner must be an active member of the department.");
    }
    const startDate = input.startDate === undefined ? project.startDate : input.startDate ? new Date(input.startDate) : null;
    const targetDate = input.targetDate === undefined ? project.targetDate : input.targetDate ? new Date(input.targetDate) : null;
    if (startDate && targetDate && targetDate < startDate) {
      throw new UnprocessableEntityException("The target date cannot be before the start date.");
    }
    const data = {
      name: input.name,
      description: input.description,
      status: input.status,
      priority: input.priority,
      ownerId: input.ownerId,
      startDate: input.startDate === undefined ? undefined : startDate,
      targetDate: input.targetDate === undefined ? undefined : targetDate,
    };
    const ownerChanged = input.ownerId !== undefined && input.ownerId !== project.ownerId;
    const updated = ownerChanged
      ? await this.changeOwner(projectId, project.ownerId, input.ownerId!, data)
      : await this.prisma.project.update({ where: { id: projectId }, data });
    const changes = diffRecord(
      { ...project, startDate: dateKey(project.startDate), targetDate: dateKey(project.targetDate) },
      { ...updated, startDate: dateKey(updated.startDate), targetDate: dateKey(updated.targetDate) },
      ["name", "description", "status", "priority", "ownerId", "startDate", "targetDate"],
    );
    if (Object.keys(changes).length > 0) {
      await this.audit.record({
        actorId,
        action: "projects.update",
        resourceType: "project",
        resourceId: projectId,
        departmentId: project.departmentId,
        metadata: changes as Prisma.InputJsonValue,
      });
    }
    const { nextNumber: _nextNumber, ...visible } = updated;
    return { message: "Project updated.", data: visible };
  }

  async addMember(actorId: string, projectId: string, input: AddMemberDto) {
    const project = await this.requireProject(actorId, projectId);
    await this.access.assert(actorId, "projects.manage_members", { departmentId: project.departmentId });
    await this.requireDepartmentMember(input.userId, project.departmentId, "Only active members of the department can join this project.");
    const member = await this.prisma.projectMember.upsert({
      where: { projectId_userId: { projectId, userId: input.userId } },
      update: {},
      create: { projectId, userId: input.userId, role: "MEMBER" },
      include: { user: person },
    });
    await this.audit.record({
      actorId,
      action: "projects.member_added",
      resourceType: "project",
      resourceId: projectId,
      departmentId: project.departmentId,
      metadata: { userId: input.userId },
    });
    return { message: "Project member added.", data: member };
  }

  async removeMember(actorId: string, projectId: string, userId: string) {
    const project = await this.requireProject(actorId, projectId);
    await this.access.assert(actorId, "projects.manage_members", { departmentId: project.departmentId });
    if (project.ownerId === userId) {
      throw new UnprocessableEntityException("The project owner cannot be removed. Choose a new owner first.");
    }
    const removed = await this.prisma.projectMember.deleteMany({ where: { projectId, userId } });
    if (removed.count === 0) {
      throw new NotFoundException("That person is not a member of this project.");
    }
    await this.audit.record({
      actorId,
      action: "projects.member_removed",
      resourceType: "project",
      resourceId: projectId,
      departmentId: project.departmentId,
      metadata: { userId },
    });
    return { message: "Project member removed.", data: { projectId, userId } };
  }

  /** People who can be assigned work in a project: active members of its department. */
  async assignable(actorId: string, projectId: string) {
    const project = await this.requireProject(actorId, projectId);
    const grants = await this.access.grantsFor(actorId);
    if (!grantAllows(grants, "tasks.view", { departmentId: project.departmentId })) {
      throw new NotFoundException("Project not found.");
    }
    const people = await this.prisma.user.findMany({
      where: { status: "ACTIVE", departmentMemberships: { some: { departmentId: project.departmentId } } },
      orderBy: [{ firstName: "asc" }, { lastName: "asc" }, { id: "asc" }],
      take: 200,
      select: { id: true, firstName: true, lastName: true },
    });
    return { message: "Assignable people retrieved.", data: people };
  }

  // ---------------------------------------------------------------------------
  // Work items
  // ---------------------------------------------------------------------------

  async listWork(actorId: string, query: WorkListQueryDto) {
    const scope = await this.access.departmentScope(actorId, "tasks.view");
    const { page, limit, skip, take } = pageWindow(query);
    const where: Prisma.WorkItemWhereInput = {
      ...workScope(scope),
      ...(query.projectId ? { projectId: query.projectId } : {}),
      ...(query.kind ? { kind: query.kind } : {}),
      ...(query.priority ? { priority: query.priority } : {}),
      ...(query.backlog === "true" ? { status: "BACKLOG" } : query.status ? { status: query.status } : {}),
      ...(query.sprintId === "none" ? { sprintId: null } : query.sprintId ? { sprintId: query.sprintId } : {}),
      AND: [
        ...(query.blocked === "true" ? [{ status: "BLOCKED" as const }] : []),
        ...(query.overdue === "true" ? [{ status: { notIn: [...COMPLETE_STATUSES] }, dueDate: { lt: kigaliStartOfDay() } }] : []),
      ],
      ...(query.mine === "true"
        ? { assigneeId: actorId }
        : query.unassigned === "true"
          ? { assigneeId: null }
          : query.assigneeId
            ? { assigneeId: query.assigneeId }
            : {}),
      ...(query.search
        ? {
            OR: [
              { title: { contains: query.search, mode: "insensitive" } },
              ...(/^\d+$/.test(query.search) ? [{ number: Number(query.search) }] : []),
              // Ticket references such as ENG-12 (same shape as workspace search).
              ...(() => {
                const match = /^([A-Za-z][A-Za-z0-9]{0,15})-(\d{1,9})$/.exec(query.search.trim());
                if (!match) return [];
                return [
                  {
                    number: Number(match[2]),
                    project: { key: { equals: match[1].toUpperCase(), mode: "insensitive" as const } },
                  },
                ];
              })(),
            ],
          }
        : {}),
    };
    const [total, items] = await Promise.all([
      this.prisma.workItem.count({ where }),
      this.prisma.workItem.findMany({
        where,
        orderBy: workOrder(query),
        skip,
        take,
        include: workInclude,
        relationLoadStrategy: "join",
      }),
    ]);
    return { message: "Work items retrieved.", data: items.map(presentWork), pagination: pageInfo(page, limit, total) };
  }

  async getWork(actorId: string, id: string) {
    const scope = await this.access.departmentScope(actorId, "tasks.view");
    const dependencyItem = {
      select: { id: true, number: true, title: true, status: true, project: { select: { key: true } } },
    } as const;
    // The stage query only uses the id. Its result is discarded when the ticket is not visible.
    const [item, stages] = await Promise.all([
      this.prisma.workItem.findFirst({
        where: { id, ...workScope(scope) },
        include: {
          ...workInclude,
          blockedBy: { include: { dependsOn: dependencyItem } },
          blocking: { include: { workItem: dependencyItem } },
        },
        relationLoadStrategy: "join",
      }),
      this.stageTimes(id),
    ]);
    if (!item) {
      throw new NotFoundException("Work item not found.");
    }
    const { blockedBy, blocking, ...rest } = item;
    const link = (entry: { id: string; number: number; title: string; status: WorkStatus; project: { key: string } }) => ({
      id: entry.id,
      reference: `${entry.project.key}-${entry.number}`,
      title: entry.title,
      status: entry.status,
    });
    return {
      message: "Work item retrieved.",
      data: {
        ...presentWork(rest),
        dependsOn: blockedBy.map((entry) => link(entry.dependsOn)),
        blocks: blocking.map((entry) => link(entry.workItem)),
        stageTimes: stages,
      },
    };
  }

  /**
   * Seconds spent in each stage, summed over every visit and listed in the order the stages were first
   * entered. The clock stops once a ticket is in a finished stage.
   */
  private async stageTimes(workItemId: string) {
    const rows = await this.prisma.$queryRaw<Array<{ status: string; seconds: number }>>(Prisma.sql`
      SELECT status, SUM(seconds)::float8 AS seconds
      FROM (
        SELECT
          to_value AS status,
          MIN(created_at) OVER (PARTITION BY to_value) AS first_seen,
          CASE
            WHEN next_at IS NULL AND to_value IN ('DONE', 'RESOLVED', 'CLOSED') THEN 0
            ELSE EXTRACT(EPOCH FROM (COALESCE(next_at, now() AT TIME ZONE 'utc') - created_at))
          END AS seconds
        FROM (
          SELECT to_value, created_at, LEAD(created_at) OVER (ORDER BY created_at, id) AS next_at
          FROM work_item_history
          WHERE work_item_id = ${workItemId}::uuid AND type IN ('CREATED', 'STATUS')
        ) AS steps
      ) AS spans
      GROUP BY status, first_seen
      ORDER BY first_seen
    `);
    return rows.map((row) => ({ status: row.status, seconds: Math.max(0, Math.round(row.seconds)) }));
  }

  async history(actorId: string, id: string, query: PageQueryDto) {
    const scope = await this.access.departmentScope(actorId, "tasks.view");
    const { page, limit, skip, take } = pageWindow(query, 50);
    const where: Prisma.WorkItemHistoryWhereInput = { workItemId: id, workItem: workScope(scope) };
    const [total, rows] = await Promise.all([
      this.prisma.workItemHistory.count({ where }),
      this.prisma.workItemHistory.findMany({
        where,
        orderBy: [{ createdAt: query.order ?? "asc" }, { id: "asc" }],
        skip,
        take,
        include: { actor: person, fromUser: person, toUser: person },
        relationLoadStrategy: "join",
      }),
    ]);
    // Every ticket has a CREATED entry, so an empty history means the ticket is missing or out of scope.
    if (total === 0) {
      throw new NotFoundException("Work item not found.");
    }
    const data = rows.map((row) => ({
      id: row.id,
      type: row.type,
      fromValue: row.fromValue,
      toValue: row.toValue,
      fromUser: row.fromUser,
      toUser: row.toUser,
      actor: row.actor,
      reason: row.reason,
      createdAt: row.createdAt,
      summary: describeHistory(row, {
        from: row.fromUser && fullName(row.fromUser),
        to: row.toUser && fullName(row.toUser),
      }),
    }));
    return { message: "History retrieved.", data, pagination: pageInfo(page, limit, total) };
  }

  async comments(actorId: string, id: string, query: PageQueryDto) {
    const scope = await this.access.departmentScope(actorId, "tasks.view");
    const { page, limit, skip, take } = pageWindow(query, 50);
    const where: Prisma.CommentWhereInput = { workItemId: id, workItem: workScope(scope) };
    const [visible, total, rows] = await Promise.all([
      this.prisma.workItem.count({ where: { id, ...workScope(scope) } }),
      this.prisma.comment.count({ where }),
      this.prisma.comment.findMany({
        where,
        orderBy: [{ createdAt: query.order ?? "asc" }, { id: "asc" }],
        skip,
        take,
        include: { author: person },
        relationLoadStrategy: "join",
      }),
    ]);
    if (visible === 0) {
      throw new NotFoundException("Work item not found.");
    }
    return { message: "Comments retrieved.", data: rows, pagination: pageInfo(page, limit, total) };
  }

  async createWork(actorId: string, input: CreateWorkDto, source?: { meetingId: string; sectionId: string; pointId: string; label: string; meetingTitle: string }) {
    const permission = input.kind === "BUG" ? "bugs.create" : "tasks.create";
    const project = await this.requireProject(actorId, input.projectId);
    const grants = await this.access.assert(actorId, permission, { departmentId: project.departmentId });
    if (input.assigneeId && !grantAllows(grants, "tasks.assign", { departmentId: project.departmentId })) {
      throw new ForbiddenException("You do not have permission to assign this work.");
    }
    const assignee = input.assigneeId
      ? await this.requireDepartmentMember(input.assigneeId, project.departmentId, "That person cannot be assigned to this work.")
      : null;
    if (input.kind !== "BUG" && (input.severity || input.stepsToReproduce || input.expectedBehavior || input.actualBehavior || input.environment)) {
      throw new UnprocessableEntityException("Bug details can only be added to bugs.");
    }
    const status: WorkStatus = input.kind === "BUG" ? "REPORTED" : "BACKLOG";
    const workType = input.workType ?? (input.kind === "BUG" ? "BUG_FIX" : "GENERAL");
    const priority = input.priority ?? "MEDIUM";
    const complexity = input.complexity ?? 2;
    // One statement allocates the number, creates the ticket and writes its first history entry.
    const rows = await this.prisma.$queryRaw<
      Array<{ id: string; number: number; rank: number; created_at: Date; first_name: string; last_name: string }>
    >(Prisma.sql`
      WITH allocated AS (
        UPDATE projects SET next_number = next_number + 1
        WHERE id = ${project.id}::uuid
        RETURNING next_number - 1 AS number
      ),
      created AS (
        INSERT INTO work_items (
          id, project_id, number, kind, title, description, work_type, status, priority, severity,
          complexity, assignee_id, reporter_id, due_date, steps_to_reproduce, expected_behavior,
          actual_behavior, environment, source_meeting_id, source_section_id, source_point_id, rank, created_at, updated_at
        )
        SELECT
          gen_random_uuid(), ${project.id}::uuid, allocated.number, ${input.kind}::"WorkKind", ${input.title},
          ${input.description || null}::text, ${workType}::"WorkType", ${status}::"WorkStatus",
          ${priority}::"WorkPriority", ${input.severity ?? null}::"Severity", ${complexity},
          ${input.assigneeId ?? null}::uuid, ${actorId}::uuid, ${input.dueDate ?? null}::date,
          ${input.stepsToReproduce || null}::text, ${input.expectedBehavior || null}::text,
          ${input.actualBehavior || null}::text, ${input.environment || null}::text,
          ${source?.meetingId ?? null}::uuid, ${source?.sectionId ?? null}::uuid, ${source?.pointId ?? null}::uuid,
          COALESCE((SELECT MAX(rank) FROM work_items WHERE project_id = ${project.id}::uuid), 0) + ${RANK_GAP},
          (now() AT TIME ZONE 'utc'), (now() AT TIME ZONE 'utc')
        FROM allocated
        RETURNING id, number, rank, created_at
      ),
      logged AS (
        INSERT INTO work_item_history (id, work_item_id, project_id, actor_id, type, to_value, reason, created_at)
        SELECT gen_random_uuid(), created.id, ${project.id}::uuid, ${actorId}::uuid, 'CREATED', ${status}, ${source?.label ?? null}::text, created.created_at
        FROM created
      )
      SELECT created.id, created.number, created.rank, created.created_at, users.first_name, users.last_name
      FROM created CROSS JOIN users
      WHERE users.id = ${actorId}::uuid
    `);
    const row = rows[0];
    if (!row) {
      throw new NotFoundException("Project not found.");
    }
    const created = presentWork({
      id: row.id,
      projectId: project.id,
      number: row.number,
      kind: input.kind,
      title: input.title,
      description: input.description || null,
      workType,
      status,
      priority,
      severity: input.severity ?? null,
      complexity,
      assigneeId: input.assigneeId ?? null,
      reporterId: actorId,
      startDate: null,
      dueDate: input.dueDate ? new Date(input.dueDate) : null,
      stepsToReproduce: input.stepsToReproduce || null,
      expectedBehavior: input.expectedBehavior || null,
      actualBehavior: input.actualBehavior || null,
      environment: input.environment || null,
      resolution: "NONE",
      rank: row.rank,
      version: 1,
      blockedReason: null,
      completedAt: null,
      sourceMeetingId: source?.meetingId ?? null,
      sourceSectionId: source?.sectionId ?? null,
      sourcePointId: source?.pointId ?? null,
      sprintId: null,
      sprint: null,
      sourceMeeting: source ? { id: source.meetingId, title: source.meetingTitle } : null,
      createdAt: row.created_at,
      updatedAt: row.created_at,
      project: { id: project.id, key: project.key, name: project.name, departmentId: project.departmentId },
      assignee,
      reporter: { id: actorId, firstName: row.first_name, lastName: row.last_name },
      _count: { comments: 0 },
    });
    if (assignee && assignee.id !== actorId) {
      this.afterCommit("notify the new assignee", () =>
        this.notifications.notify(assignee.id, {
          title: "Work was assigned to you",
          body: `${project.key}-${row.number}: ${input.title}`,
          resourceType: "work",
          resourceId: row.id,
          link: workLink(project.id, row.id),
        }),
      );
    }
    return { message: "Work item created.", data: created };
  }

  async updateWork(actorId: string, id: string, input: UpdateWorkDto) {
    const item = await this.prisma.workItem.findUnique({
      where: { id },
      include: workInclude,
      relationLoadStrategy: "join",
    });
    const grants = await this.access.grantsFor(actorId);
    if (!item || !grantAllows(grants, "tasks.view", { departmentId: item.project.departmentId })) {
      throw new NotFoundException("Work item not found.");
    }
    this.assertWorkUpdate(grants, actorId, item);
    if (item.version !== input.version) {
      throw conflict(item);
    }
    let sprint: { id: string; name: string; status: "PLANNED" | "ACTIVE" | "COMPLETED" } | null = item.sprint;
    if (input.sprintId !== undefined && input.sprintId !== item.sprintId) {
      sprint = input.sprintId ? await this.requireOpenSprint(input.sprintId, item.projectId) : null;
    }
    const plan = planWorkChange(item, { ...input, ...(input.sprintId !== undefined ? { sprintName: sprint?.name ?? null } : {}) });
    const { changes, history } = plan;
    if (history.length === 0 && Object.keys(changes).length === 0) {
      return { message: "Nothing to change.", data: presentWork(item) };
    }
    let assignee: Person | null = item.assignee;
    if (changes.assigneeId !== undefined) {
      if (!grantAllows(grants, "tasks.assign", { departmentId: item.project.departmentId })) {
        throw new ForbiddenException("You do not have permission to assign this work.");
      }
      assignee = changes.assigneeId
        ? await this.requireDepartmentMember(changes.assigneeId, item.project.departmentId, "That person cannot be assigned to this work.")
        : null;
    }
    const updated = await this.applyUpdate(actorId, item, changes, history);
    if (!updated) {
      const current = await this.prisma.workItem.findUnique({ where: { id }, include: workInclude, relationLoadStrategy: "join" });
      throw conflict(current ?? item);
    }
    const result = presentWork({
      ...item,
      ...(changes.title !== undefined ? { title: changes.title } : {}),
      ...(changes.description !== undefined ? { description: changes.description } : {}),
      ...(changes.status !== undefined ? { status: changes.status } : {}),
      ...(changes.priority !== undefined ? { priority: changes.priority } : {}),
      ...(changes.complexity !== undefined ? { complexity: changes.complexity } : {}),
      ...(changes.rank !== undefined ? { rank: changes.rank } : {}),
      ...(changes.sprintId !== undefined ? { sprintId: changes.sprintId, sprint } : {}),
      ...(changes.resolution !== undefined ? { resolution: changes.resolution } : {}),
      ...(changes.assigneeId !== undefined ? { assigneeId: changes.assigneeId, assignee } : {}),
      ...(changes.dueDate !== undefined ? { dueDate: changes.dueDate ? new Date(changes.dueDate) : null } : {}),
      blockedReason: updated.blockedReason,
      completedAt: updated.completedAt,
      version: updated.version,
      updatedAt: updated.updatedAt,
    });
    if (changes.assigneeId !== undefined) {
      const newAssignee = changes.assigneeId;
      this.afterCommit("record the assignment", async () => {
        await this.audit.record({
          actorId,
          action: "work.assign",
          resourceType: "work_item",
          resourceId: id,
          departmentId: item.project.departmentId,
          metadata: { from: item.assigneeId, to: newAssignee },
        });
        if (newAssignee && newAssignee !== actorId) {
          await this.notifications.notify(newAssignee, {
            title: "Work was assigned to you",
            body: `${item.project.key}-${item.number}: ${changes.title ?? item.title}`,
            resourceType: "work",
            resourceId: id,
            link: workLink(item.projectId, id),
          });
        }
      });
    }
    if (changes.status === "BLOCKED") {
      this.afterCommit("tell people the work is blocked", () =>
        this.notifications.notifyMany(
          [item.assigneeId, item.reporterId].filter((userId): userId is string => !!userId && userId !== actorId),
          {
            title: "Your work was marked as blocked",
            body: `${item.project.key}-${item.number}: ${changes.title ?? item.title}${updated.blockedReason ? `. Reason: ${updated.blockedReason}` : ""}`,
            resourceType: "work",
            resourceId: id,
            link: workLink(item.projectId, id),
          },
        ),
      );
    }
    return { message: "Work item updated.", data: result };
  }

  async addDependency(actorId: string, id: string, dependsOnId: string) {
    if (id === dependsOnId) {
      throw new UnprocessableEntityException("A work item cannot depend on itself.");
    }
    const [item, dependency] = await Promise.all([
      this.prisma.workItem.findUnique({ where: { id }, include: { project: true } }),
      this.prisma.workItem.findUnique({ where: { id: dependsOnId }, select: { projectId: true } }),
    ]);
    const grants = await this.access.grantsFor(actorId);
    if (!item || !grantAllows(grants, "tasks.view", { departmentId: item.project.departmentId })) {
      throw new NotFoundException("Work item not found.");
    }
    if (!dependency || dependency.projectId !== item.projectId) {
      throw new NotFoundException("Both work items must belong to the same project.");
    }
    this.assertWorkUpdate(grants, actorId, item);
    const record = await this.prisma.workDependency.create({ data: { workItemId: id, dependsOnId } });
    await this.audit.record({ actorId, action: "work.dependency_add", resourceType: "work_item", resourceId: id, departmentId: item.project.departmentId, metadata: { dependsOnId } });
    return { message: "Dependency recorded.", data: record };
  }

  async comment(actorId: string, id: string, body: string) {
    const item = await this.prisma.workItem.findUnique({
      where: { id },
      select: { projectId: true, number: true, title: true, assigneeId: true, reporterId: true, project: { select: { key: true, departmentId: true } } },
    });
    const grants = await this.access.grantsFor(actorId);
    if (!item || !grantAllows(grants, "tasks.view", { departmentId: item.project.departmentId })) {
      throw new NotFoundException("Work item not found.");
    }
    if (!grantAllows(grants, "comments.create", { departmentId: item.project.departmentId })) {
      throw new ForbiddenException("You do not have permission to perform this action.");
    }
    const comment = await this.prisma.comment.create({
      data: { workItemId: id, authorId: actorId, body },
      include: { author: person },
    });
    await this.audit.record({ actorId, action: "work.comment", resourceType: "work_item", resourceId: id, departmentId: item.project.departmentId, metadata: { commentId: comment.id } });
    this.afterCommit("tell people about the comment", () =>
      this.notifications.notifyMany(
        [item.assigneeId, item.reporterId].filter((userId): userId is string => !!userId && userId !== actorId),
        {
          title: "New comment on your work",
          body: `${comment.author.firstName} ${comment.author.lastName} commented on ${item.project.key}-${item.number}: ${item.title}`,
          resourceType: "work",
          resourceId: id,
          link: workLink(item.projectId, id),
        },
      ),
    );
    return { message: "Comment added.", data: comment };
  }

  // ---------------------------------------------------------------------------
  // Helpers
  // ---------------------------------------------------------------------------

  /** Loads a project the actor may see. Out-of-scope projects look the same as missing ones. */
  private async requireProject(actorId: string, id: string) {
    const project = await this.prisma.project.findUnique({ where: { id } });
    const grants = await this.access.grantsFor(actorId);
    if (!project || !grantAllows(grants, "projects.view", { departmentId: project.departmentId })) {
      throw new NotFoundException("Project not found.");
    }
    return project;
  }

  /** A sprint of the same project that can still take work. A finished sprint cannot. */
  private async requireOpenSprint(sprintId: string, projectId: string) {
    const sprint = await this.prisma.sprint.findFirst({
      where: { id: sprintId, projectId },
      select: { id: true, name: true, status: true },
    });
    if (!sprint) throw new UnprocessableEntityException("That sprint does not belong to this project.");
    if (sprint.status === "COMPLETED") throw new UnprocessableEntityException("A completed sprint cannot take more work.");
    return sprint;
  }

  private async requireDepartmentMember(userId: string, departmentId: string, message: string): Promise<Person> {
    const user = await this.prisma.user.findFirst({
      where: { id: userId, status: "ACTIVE", departmentMemberships: { some: { departmentId } } },
      select: { id: true, firstName: true, lastName: true },
    });
    if (!user) {
      throw new UnprocessableEntityException(message);
    }
    return user;
  }

  private async changeOwner(projectId: string, previousOwnerId: string, ownerId: string, data: Prisma.ProjectUpdateInput | Prisma.ProjectUncheckedUpdateInput) {
    const [updated] = await this.prisma.$transaction([
      this.prisma.project.update({ where: { id: projectId }, data: data as Prisma.ProjectUncheckedUpdateInput }),
      this.prisma.projectMember.updateMany({ where: { projectId, userId: previousOwnerId }, data: { role: "MEMBER" } }),
      this.prisma.projectMember.upsert({
        where: { projectId_userId: { projectId, userId: ownerId } },
        update: { role: "OWNER" },
        create: { projectId, userId: ownerId, role: "OWNER" },
      }),
    ]);
    return updated;
  }

  /**
   * Applies a ticket change in one statement: the update only matches when the version is still the
   * one the client saw, and the history rows are written in the same statement. Returns null on a stale version.
   */
  private async applyUpdate(actorId: string, item: WorkRecord, changes: WorkChanges, history: HistoryEntry[]) {
    const sets: Prisma.Sql[] = [Prisma.sql`version = version + 1`, Prisma.sql`updated_at = (now() AT TIME ZONE 'utc')`];
    if (changes.title !== undefined) sets.push(Prisma.sql`title = ${changes.title}`);
    if (changes.description !== undefined) sets.push(Prisma.sql`description = ${changes.description}::text`);
    if (changes.status !== undefined) sets.push(Prisma.sql`status = ${changes.status}::"WorkStatus"`);
    if (changes.priority !== undefined) sets.push(Prisma.sql`priority = ${changes.priority}::"WorkPriority"`);
    if (changes.assigneeId !== undefined) sets.push(Prisma.sql`assignee_id = ${changes.assigneeId}::uuid`);
    if (changes.dueDate !== undefined) sets.push(Prisma.sql`due_date = ${changes.dueDate}::date`);
    if (changes.complexity !== undefined) sets.push(Prisma.sql`complexity = ${changes.complexity}`);
    if (changes.rank !== undefined) sets.push(Prisma.sql`rank = ${changes.rank}`);
    if (changes.sprintId !== undefined) sets.push(Prisma.sql`sprint_id = ${changes.sprintId}::uuid`);
    if (changes.resolution !== undefined) sets.push(Prisma.sql`resolution = ${changes.resolution}::"BugResolution"`);
    if (changes.blockedReason !== undefined) sets.push(Prisma.sql`blocked_reason = ${changes.blockedReason}::text`);
    if (changes.completion === "set") sets.push(Prisma.sql`completed_at = (now() AT TIME ZONE 'utc')`);
    if (changes.completion === "clear") sets.push(Prisma.sql`completed_at = NULL`);

    const logged =
      history.length === 0
        ? Prisma.empty
        : Prisma.sql`, logged AS (
            INSERT INTO work_item_history (id, work_item_id, project_id, actor_id, type, from_value, to_value, from_user_id, to_user_id, reason, created_at)
            SELECT gen_random_uuid(), changed.id, changed.project_id, ${actorId}::uuid, v.type, v.from_value, v.to_value, v.from_user_id, v.to_user_id, v.reason, (now() AT TIME ZONE 'utc')
            FROM changed
            CROSS JOIN (VALUES ${Prisma.join(
              history.map(
                (entry) =>
                  Prisma.sql`(${entry.type}::"WorkHistoryType", ${entry.fromValue}::text, ${entry.toValue}::text, ${entry.fromUserId}::uuid, ${entry.toUserId}::uuid, ${entry.reason}::text)`,
              ),
            )}) AS v(type, from_value, to_value, from_user_id, to_user_id, reason)
          )`;

    const rows = await this.prisma.$queryRaw<
      Array<{ version: number; updated_at: Date; completed_at: Date | null; blocked_reason: string | null }>
    >(Prisma.sql`
      WITH changed AS (
        UPDATE work_items SET ${Prisma.join(sets)}
        WHERE id = ${item.id}::uuid AND version = ${item.version}
        RETURNING id, project_id, version, updated_at, completed_at, blocked_reason
      )${logged}
      SELECT version, updated_at, completed_at, blocked_reason FROM changed
    `);
    const row = rows[0];
    return row
      ? { version: row.version, updatedAt: row.updated_at, completedAt: row.completed_at, blockedReason: row.blocked_reason }
      : null;
  }

  assertWorkUpdate(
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

  /** Runs side effects that must never delay or fail the request that caused them. */
  private afterCommit(label: string, task: () => Promise<unknown>) {
    setImmediate(() => {
      task().catch((error: unknown) => {
        this.logger.error(`Could not ${label}.`, error instanceof Error ? error.stack : undefined);
      });
    });
  }
}

function workLink(projectId: string, workId: string) {
  return `/engineering/${projectId}/work/${workId}`;
}

function workScope(scope: string[] | "all"): Prisma.WorkItemWhereInput {
  return scope === "all" ? {} : { project: { departmentId: { in: scope } } };
}

function workOrder(query: WorkListQueryDto): Prisma.WorkItemOrderByWithRelationInput[] {
  if (!query.sort) {
    return [{ rank: "asc" }, { updatedAt: "desc" }, { id: "asc" }];
  }
  const direction = query.order ?? (query.sort === "createdAt" || query.sort === "updatedAt" ? "desc" : "asc");
  return [{ [query.sort]: direction }, { id: "asc" }];
}

function fullName(user: { firstName: string; lastName: string }) {
  return `${user.firstName} ${user.lastName}`;
}

function conflict(current: WorkRecord) {
  return new ConflictException({ message: CONFLICT_MESSAGE, code: "VERSION_CONFLICT", data: presentWork(current) });
}

type ProjectGroup = { projectId: string; status: WorkStatus; _count: { _all: number }; _sum: { complexity: number | null } };

/** Counts and progress from grouped work items. Progress is effort based, never a count of open tickets. */
function summarize(groups: ProjectGroup[]) {
  let total = 0;
  let done = 0;
  let blocked = 0;
  let totalComplexity = 0;
  let doneComplexity = 0;
  const byStatus: Record<string, number> = {};
  for (const group of groups) {
    const count = group._count._all;
    const complexity = group._sum.complexity ?? 0;
    total += count;
    totalComplexity += complexity;
    byStatus[group.status] = (byStatus[group.status] ?? 0) + count;
    if (isComplete(group.status)) {
      done += count;
      doneComplexity += complexity;
    }
    if (group.status === "BLOCKED") blocked += count;
  }
  return {
    totalCount: total,
    doneCount: done,
    openCount: total - done,
    blockedCount: blocked,
    byStatus,
    progress: progressPercent(doneComplexity, totalComplexity),
  };
}

function diffRecord(before: Record<string, unknown>, after: Record<string, unknown>, keys: string[]) {
  const changes: Record<string, { from: unknown; to: unknown }> = {};
  for (const key of keys) {
    if (before[key] !== after[key]) {
      changes[key] = { from: before[key] ?? null, to: after[key] ?? null };
    }
  }
  return changes;
}

export function presentWork(item: WorkRecord) {
  const { _count, ...rest } = item;
  return { ...rest, reference: `${item.project.key}-${item.number}`, commentCount: _count.comments };
}
