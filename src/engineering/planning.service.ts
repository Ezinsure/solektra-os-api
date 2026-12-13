import { ConflictException, HttpException, Injectable, Logger, NotFoundException, UnprocessableEntityException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { PrismaService } from "../database/prisma.service";
import { AccessService } from "../platform/access/access.service";
import { grantAllows } from "../platform/access/catalog";
import { AuditService } from "../platform/audit/audit.service";
import { kigaliDateKey } from "../reporting/time";
import { UpdateWorkDto } from "./engineering.dto";
import { EngineeringService, presentWork, workInclude } from "./engineering.service";
import { BulkChangeDto, CompleteSprintDto, CreateSprintDto, RankDto, StartSprintDto, UpdateSprintDto } from "./planning.dto";
import { planRank } from "./work-rank";
import { COMPLETE_STATUSES } from "./work-rules";

const READING_ORDER: Prisma.WorkItemOrderByWithRelationInput[] = [{ rank: "asc" }, { createdAt: "asc" }, { id: "asc" }];
const BOARD_LIMIT = 500;
const SPRINT_DAYS = 14;
const SPRINT_CONFLICT = "This sprint was changed by someone else. Review the latest version and try again.";

type SprintRow = Prisma.SprintGetPayload<object>;

function toDate(value: string | null | undefined): Date | null | undefined {
  if (value === undefined) return undefined;
  return value === null ? null : new Date(`${value}T00:00:00.000Z`);
}

function dayKey(value: Date | null): string | null {
  return value ? value.toISOString().slice(0, 10) : null;
}

function addDays(key: string, days: number): string {
  const date = new Date(`${key}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

export function presentSprint(sprint: SprintRow) {
  const { createdById: _createdById, ...rest } = sprint;
  return rest;
}

/** Planning for a project: the board, the ordered backlog, sprints, and the ranking and bulk changes behind them. */
@Injectable()
export class PlanningService {
  private readonly logger = new Logger(PlanningService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly access: AccessService,
    private readonly audit: AuditService,
    private readonly engineering: EngineeringService,
  ) {}

  // ---------------------------------------------------------------------------
  // Reading
  // ---------------------------------------------------------------------------

  /** The board: one sprint's tickets, or all started work when the project has no active sprint. */
  async board(actorId: string, projectId: string, sprintId?: string) {
    const { project, grants } = await this.visibleProject(actorId, projectId);
    let sprint: SprintRow | null = null;
    if (sprintId) {
      sprint = await this.prisma.sprint.findFirst({ where: { id: sprintId, projectId } });
      if (!sprint) throw new NotFoundException("Sprint not found.");
    } else {
      sprint = await this.prisma.sprint.findFirst({ where: { projectId, status: "ACTIVE" } });
    }
    const since = new Date(Date.now() - 14 * 24 * 60 * 60 * 1000);
    const where: Prisma.WorkItemWhereInput = sprint
      ? { projectId, sprintId: sprint.id }
      : { projectId, status: { not: "BACKLOG" }, OR: [{ status: { notIn: [...COMPLETE_STATUSES] } }, { completedAt: { gte: since } }] };
    const items = await this.prisma.workItem.findMany({ where, orderBy: READING_ORDER, take: BOARD_LIMIT + 1, include: workInclude, relationLoadStrategy: "join" });
    const sprints = await this.prisma.sprint.findMany({
      where: { projectId, status: { not: "COMPLETED" } },
      orderBy: [{ status: "asc" }, { createdAt: "asc" }],
      select: { id: true, name: true, status: true },
    });
    return {
      message: "Board retrieved.",
      data: {
        mode: sprint ? ("sprint" as const) : ("all" as const),
        sprint: sprint ? presentSprint(sprint) : null,
        sprints,
        truncated: items.length > BOARD_LIMIT,
        canManage: grantAllows(grants, "sprints.manage", { departmentId: project.departmentId }),
        items: items.slice(0, BOARD_LIMIT).map(presentWork),
      },
    };
  }

  /** The planning page: open sprints with their tickets, the ordered backlog, and recent finished sprints. */
  async planning(actorId: string, projectId: string) {
    const { project, grants } = await this.visibleProject(actorId, projectId);
    const [sprints, backlog, finished] = await Promise.all([
      this.prisma.sprint.findMany({ where: { projectId, status: { not: "COMPLETED" } }, orderBy: [{ status: "asc" }, { createdAt: "asc" }] }),
      this.prisma.workItem.findMany({
        where: { projectId, sprintId: null, status: { notIn: [...COMPLETE_STATUSES] } },
        orderBy: READING_ORDER,
        take: BOARD_LIMIT + 1,
        include: workInclude,
        relationLoadStrategy: "join",
      }),
      this.prisma.sprint.findMany({ where: { projectId, status: "COMPLETED" }, orderBy: { completedAt: "desc" }, take: 10 }),
    ]);
    const sprintItems = sprints.length
      ? await this.prisma.workItem.findMany({
          where: { projectId, sprintId: { in: sprints.map((sprint) => sprint.id) } },
          orderBy: READING_ORDER,
          take: BOARD_LIMIT,
          include: workInclude,
          relationLoadStrategy: "join",
        })
      : [];
    return {
      message: "Planning retrieved.",
      data: {
        canManage: grantAllows(grants, "sprints.manage", { departmentId: project.departmentId }),
        sprints: sprints.map((sprint) => ({ ...presentSprint(sprint), items: sprintItems.filter((item) => item.sprintId === sprint.id).map(presentWork) })),
        backlog: backlog.slice(0, BOARD_LIMIT).map(presentWork),
        backlogTruncated: backlog.length > BOARD_LIMIT,
        history: finished.map(presentSprint),
      },
    };
  }

  // ---------------------------------------------------------------------------
  // Ranking and bulk changes
  // ---------------------------------------------------------------------------

  /** Puts a ticket at a position among the project's tickets. Only ranks change, so nobody sees a version conflict. */
  async rank(actorId: string, workId: string, input: RankDto) {
    if (input.beforeId && input.afterId) {
      throw new UnprocessableEntityException("Choose either beforeId or afterId, not both.");
    }
    const item = await this.prisma.workItem.findUnique({
      where: { id: workId },
      select: { id: true, projectId: true, assigneeId: true, reporterId: true, project: { select: { departmentId: true } } },
    });
    const grants = await this.access.grantsFor(actorId);
    if (!item || !grantAllows(grants, "tasks.view", { departmentId: item.project.departmentId })) {
      throw new NotFoundException("Work item not found.");
    }
    this.engineering.assertWorkUpdate(grants, actorId, item);
    if (input.beforeId === workId || input.afterId === workId) {
      throw new UnprocessableEntityException("A ticket cannot be placed next to itself.");
    }

    const result = await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw(Prisma.sql`SELECT pg_advisory_xact_lock(hashtext(${`rank:${item.projectId}`}))`);
      const order = await tx.$queryRaw<Array<{ id: string; rank: number }>>(Prisma.sql`
        SELECT id, rank FROM work_items WHERE project_id = ${item.projectId}::uuid ORDER BY rank, created_at, id
      `);
      let plan;
      try {
        plan = planRank(order, workId, { beforeId: input.beforeId, afterId: input.afterId });
      } catch {
        throw new UnprocessableEntityException("The ticket to place it next to is not in this project.");
      }
      if (plan.changes.length > 0) {
        await tx.$executeRaw(Prisma.sql`
          UPDATE work_items SET rank = v.rank
          FROM (VALUES ${Prisma.join(plan.changes.map((change) => Prisma.sql`(${change.id}::uuid, ${change.rank}::integer)`))}) AS v(id, rank)
          WHERE work_items.id = v.id
        `);
      }
      return plan;
    });
    return { message: "Order saved.", data: { id: workId, rank: result.rank, renumbered: result.renumbered } };
  }

  /**
   * Changes several tickets at once. Each ticket goes through the same rules and history as a single change,
   * and the answer lists exactly which tickets changed and which did not, with the reason.
   */
  async bulk(actorId: string, input: BulkChangeDto) {
    const { ids, reason } = input;
    const changes: Partial<Pick<UpdateWorkDto, "status" | "priority" | "assigneeId" | "sprintId">> = {};
    if (input.status !== undefined) changes.status = input.status;
    if (input.priority !== undefined) changes.priority = input.priority;
    if (input.assigneeId !== undefined) changes.assigneeId = input.assigneeId;
    if (input.sprintId !== undefined) changes.sprintId = input.sprintId;
    if (Object.keys(changes).length === 0) {
      throw new UnprocessableEntityException("Choose at least one change to make.");
    }
    const scope = await this.access.departmentScope(actorId, "tasks.view");
    const found = await this.prisma.workItem.findMany({
      where: { id: { in: ids }, ...(scope === "all" ? {} : { project: { departmentId: { in: scope } } }) },
      select: { id: true, version: true, number: true, project: { select: { key: true } } },
    });
    const byId = new Map(found.map((item) => [item.id, item]));

    const updated: string[] = [];
    const failed: Array<{ id: string; reference: string | null; message: string }> = [];
    for (const id of ids) {
      const current = byId.get(id);
      if (!current) {
        failed.push({ id, reference: null, message: "Work item not found." });
        continue;
      }
      try {
        await this.engineering.updateWork(actorId, id, { version: current.version, ...changes, ...(reason ? { reason } : {}) });
        updated.push(id);
      } catch (error) {
        const message =
          error instanceof HttpException
            ? this.messageOf(error)
            : "Could not change this ticket.";
        if (!(error instanceof HttpException)) this.logger.error("Bulk change failed.", error instanceof Error ? error.stack : undefined);
        failed.push({ id, reference: `${current.project.key}-${current.number}`, message });
      }
    }
    this.later("record the bulk change", () =>
      this.audit.record({ actorId, action: "work.bulk_update", resourceType: "work_item", metadata: { requested: ids.length, updated: updated.length, failed: failed.length, fields: Object.keys(changes) } }),
    );
    const message = failed.length === 0 ? `Changed ${updated.length} ${updated.length === 1 ? "ticket" : "tickets"}.` : `Changed ${updated.length} of ${ids.length}. ${failed.length} could not be changed.`;
    return { message, data: { updated, failed } };
  }

  // ---------------------------------------------------------------------------
  // Sprints
  // ---------------------------------------------------------------------------

  async createSprint(actorId: string, projectId: string, input: CreateSprintDto) {
    const { project } = await this.manageableProject(actorId, projectId);
    this.assertDates(input.startsOn ?? null, input.endsOn ?? null);
    const count = await this.prisma.sprint.count({ where: { projectId } });
    const sprint = await this.prisma.sprint.create({
      data: {
        projectId,
        name: input.name ?? `Sprint ${count + 1}`,
        goal: input.goal || null,
        startsOn: toDate(input.startsOn) ?? null,
        endsOn: toDate(input.endsOn) ?? null,
        createdById: actorId,
      },
    });
    this.later("record the new sprint", () =>
      this.audit.record({ actorId, action: "sprint.create", resourceType: "sprint", resourceId: sprint.id, departmentId: project.departmentId, metadata: { name: sprint.name } }),
    );
    return { message: "Sprint created.", data: presentSprint(sprint) };
  }

  async updateSprint(actorId: string, sprintId: string, input: UpdateSprintDto) {
    const { sprint, project } = await this.manageableSprint(actorId, sprintId);
    if (sprint.status === "COMPLETED") {
      throw new UnprocessableEntityException("A completed sprint cannot be changed.");
    }
    const startsOn = input.startsOn === undefined ? dayKey(sprint.startsOn) : input.startsOn;
    const endsOn = input.endsOn === undefined ? dayKey(sprint.endsOn) : input.endsOn;
    this.assertDates(startsOn, endsOn);
    const data: Prisma.SprintUncheckedUpdateManyInput = { version: { increment: 1 } };
    if (input.name !== undefined) data.name = input.name;
    if (input.goal !== undefined) data.goal = input.goal || null;
    if (input.startsOn !== undefined) data.startsOn = toDate(input.startsOn);
    if (input.endsOn !== undefined) data.endsOn = toDate(input.endsOn);
    const changed = await this.prisma.sprint.updateMany({ where: { id: sprintId, version: input.version }, data });
    if (changed.count === 0) await this.throwConflict(sprintId);
    const updated = await this.prisma.sprint.findUniqueOrThrow({ where: { id: sprintId } });
    this.later("record the sprint change", () =>
      this.audit.record({ actorId, action: "sprint.update", resourceType: "sprint", resourceId: sprintId, departmentId: project.departmentId, metadata: { name: updated.name } }),
    );
    return { message: "Sprint saved.", data: presentSprint(updated) };
  }

  async startSprint(actorId: string, sprintId: string, input: StartSprintDto) {
    const { sprint, project } = await this.manageableSprint(actorId, sprintId);
    if (sprint.status !== "PLANNED") {
      throw new UnprocessableEntityException("Only a planned sprint can be started.");
    }
    const startsOn = input.startsOn ?? dayKey(sprint.startsOn) ?? kigaliDateKey(new Date());
    const endsOn = input.endsOn ?? dayKey(sprint.endsOn) ?? addDays(startsOn, SPRINT_DAYS);
    this.assertDates(startsOn, endsOn);
    try {
      const changed = await this.prisma.sprint.updateMany({
        where: { id: sprintId, version: input.version, status: "PLANNED" },
        data: { status: "ACTIVE", startedAt: new Date(), startsOn: toDate(startsOn), endsOn: toDate(endsOn), version: { increment: 1 } },
      });
      if (changed.count === 0) await this.throwConflict(sprintId);
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        throw new ConflictException("Another sprint is already active in this project. Complete it first.");
      }
      throw error;
    }
    const started = await this.prisma.sprint.findUniqueOrThrow({ where: { id: sprintId } });
    this.later("record the sprint start", () =>
      this.audit.record({ actorId, action: "sprint.start", resourceType: "sprint", resourceId: sprintId, departmentId: project.departmentId, metadata: { name: started.name } }),
    );
    return { message: "Sprint started.", data: presentSprint(started) };
  }

  /** Closes the active sprint, records what was finished, and moves unfinished tickets on as chosen. */
  async completeSprint(actorId: string, sprintId: string, input: CompleteSprintDto) {
    const { sprint, project } = await this.manageableSprint(actorId, sprintId);
    if (sprint.status !== "ACTIVE") {
      throw new UnprocessableEntityException("Only the active sprint can be completed.");
    }
    let target: { id: string; name: string } | null = null;
    if (input.carryTo) {
      const next = await this.prisma.sprint.findFirst({ where: { id: input.carryTo, projectId: sprint.projectId }, select: { id: true, name: true, status: true } });
      if (!next || next.status !== "PLANNED") {
        throw new UnprocessableEntityException("Unfinished work can only move to a planned sprint of this project.");
      }
      target = { id: next.id, name: next.name };
    }

    const carried = await this.prisma.$transaction(async (tx) => {
      const items = await tx.workItem.findMany({ where: { sprintId }, select: { status: true, complexity: true } });
      const done = items.filter((item) => COMPLETE_STATUSES.includes(item.status));
      const changed = await tx.sprint.updateMany({
        where: { id: sprintId, version: input.version, status: "ACTIVE" },
        data: {
          status: "COMPLETED",
          completedAt: new Date(),
          version: { increment: 1 },
          committedCount: items.length,
          completedCount: done.length,
          carriedCount: items.length - done.length,
          committedComplexity: items.reduce((sum, item) => sum + item.complexity, 0),
          completedComplexity: done.reduce((sum, item) => sum + item.complexity, 0),
        },
      });
      if (changed.count === 0) return null;
      return this.releaseWork(tx, { actorId, sprintId, sprintName: sprint.name, targetId: target?.id ?? null, targetName: target?.name ?? null, onlyUnfinished: true });
    });
    if (carried === null) await this.throwConflict(sprintId);
    const completed = await this.prisma.sprint.findUniqueOrThrow({ where: { id: sprintId } });
    this.later("record the sprint completion", () =>
      this.audit.record({
        actorId,
        action: "sprint.complete",
        resourceType: "sprint",
        resourceId: sprintId,
        departmentId: project.departmentId,
        metadata: { name: completed.name, completed: completed.completedCount, carried: completed.carriedCount, carriedTo: target?.name ?? "backlog" },
      }),
    );
    return { message: "Sprint completed.", data: presentSprint(completed) };
  }

  /** Only a planned sprint can be deleted. Its tickets return to the backlog. */
  async removeSprint(actorId: string, sprintId: string) {
    const { sprint, project } = await this.manageableSprint(actorId, sprintId);
    if (sprint.status !== "PLANNED") {
      throw new UnprocessableEntityException("Only a planned sprint can be deleted.");
    }
    await this.prisma.$transaction(async (tx) => {
      await this.releaseWork(tx, { actorId, sprintId, sprintName: sprint.name, targetId: null, targetName: null, onlyUnfinished: false });
      await tx.sprint.delete({ where: { id: sprintId } });
    });
    this.later("record the sprint removal", () =>
      this.audit.record({ actorId, action: "sprint.delete", resourceType: "sprint", resourceId: sprintId, departmentId: project.departmentId, metadata: { name: sprint.name } }),
    );
    return { message: "Sprint deleted.", data: { id: sprintId } };
  }

  // ---------------------------------------------------------------------------
  // Helpers
  // ---------------------------------------------------------------------------

  /**
   * Moves a sprint's tickets to another sprint or to the backlog in one statement, with a history entry per
   * ticket. A task that goes back to the backlog from "To do" returns to the Backlog stage, as it does when it
   * is moved out by hand. Returns how many tickets moved.
   */
  private async releaseWork(
    tx: Prisma.TransactionClient,
    move: { actorId: string; sprintId: string; sprintName: string; targetId: string | null; targetName: string | null; onlyUnfinished: boolean },
  ): Promise<number> {
    const complete = Prisma.join([...COMPLETE_STATUSES].map((status) => Prisma.sql`${status}::"WorkStatus"`));
    const filter = move.onlyUnfinished ? Prisma.sql`AND status NOT IN (${complete})` : Prisma.empty;
    const moved = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
      WITH old AS (
        SELECT id, status FROM work_items WHERE sprint_id = ${move.sprintId}::uuid ${filter} FOR UPDATE
      ), changed AS (
        UPDATE work_items w SET
          sprint_id = ${move.targetId}::uuid,
          status = CASE WHEN ${move.targetId}::uuid IS NULL AND w.kind = 'TASK' AND old.status = 'TODO' THEN 'BACKLOG'::"WorkStatus" ELSE w.status END,
          version = w.version + 1,
          updated_at = (now() AT TIME ZONE 'utc')
        FROM old WHERE w.id = old.id
        RETURNING w.id, w.project_id, old.status AS from_status, w.status AS to_status
      ), sprint_log AS (
        INSERT INTO work_item_history (id, work_item_id, project_id, actor_id, type, from_value, to_value, reason, created_at)
        SELECT gen_random_uuid(), id, project_id, ${move.actorId}::uuid, 'SPRINT'::"WorkHistoryType", ${move.sprintName}::text, ${move.targetName}::text, NULL, (now() AT TIME ZONE 'utc')
        FROM changed
      ), status_log AS (
        INSERT INTO work_item_history (id, work_item_id, project_id, actor_id, type, from_value, to_value, reason, created_at)
        SELECT gen_random_uuid(), id, project_id, ${move.actorId}::uuid, 'STATUS'::"WorkHistoryType", from_status::text, to_status::text, 'Removed from a sprint', (now() AT TIME ZONE 'utc')
        FROM changed WHERE from_status <> to_status
      )
      SELECT id FROM changed
    `);
    return moved.length;
  }

  private assertDates(startsOn: string | null, endsOn: string | null) {
    if (startsOn && endsOn && endsOn < startsOn) {
      throw new UnprocessableEntityException("The sprint cannot end before it starts.");
    }
  }

  private async throwConflict(sprintId: string): Promise<never> {
    const current = await this.prisma.sprint.findUnique({ where: { id: sprintId } });
    throw new ConflictException({ message: SPRINT_CONFLICT, code: "VERSION_CONFLICT", data: current ? presentSprint(current) : null });
  }

  private messageOf(error: HttpException): string {
    const body = error.getResponse();
    if (typeof body === "string") return body;
    const message = (body as { message?: unknown }).message;
    return Array.isArray(message) ? message.join(" ") : typeof message === "string" ? message : error.message;
  }

  /** A project the actor may see tickets in. Anything else looks like a missing project. */
  private async visibleProject(actorId: string, projectId: string) {
    const project = await this.prisma.project.findUnique({ where: { id: projectId }, select: { id: true, key: true, departmentId: true } });
    const grants = await this.access.grantsFor(actorId);
    if (!project || !grantAllows(grants, "projects.view", { departmentId: project.departmentId }) || !grantAllows(grants, "tasks.view", { departmentId: project.departmentId })) {
      throw new NotFoundException("Project not found.");
    }
    return { project, grants };
  }

  private async manageableProject(actorId: string, projectId: string) {
    const visible = await this.visibleProject(actorId, projectId);
    await this.access.assert(actorId, "sprints.manage", { departmentId: visible.project.departmentId });
    return visible;
  }

  private async manageableSprint(actorId: string, sprintId: string) {
    const sprint = await this.prisma.sprint.findUnique({ where: { id: sprintId } });
    if (!sprint) throw new NotFoundException("Sprint not found.");
    const { project } = await this.manageableProject(actorId, sprint.projectId);
    return { sprint, project };
  }

  /** Runs side effects that must never delay or fail the request that caused them. */
  private later(label: string, task: () => Promise<unknown>) {
    setImmediate(() => {
      task().catch((error: unknown) => {
        this.logger.error(`Could not ${label}.`, error instanceof Error ? error.stack : undefined);
      });
    });
  }
}
