import { ForbiddenException, Injectable, NotFoundException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { PrismaService } from "../database/prisma.service";
import { describeActivity } from "../engineering/activity";
import { AccessService } from "../platform/access/access.service";
import { visibleDepartmentIds } from "../platform/access/catalog";
import { AuditService } from "../platform/audit/audit.service";
import { dayKeys, idealBurndown, lastWeeks, pivotFlow, previousRange, resolveRange, round1, weekKeys, type Range } from "./flow";
import { DONE, dueEnd, inDepartments, local, stamp, type Scope } from "./insights.sql";
import { assessFromCounts } from "./metrics";
import { kigaliDateKey, parseKigaliDate } from "./time";

const person = { select: { id: true, firstName: true, lastName: true } };
const STALE_DAYS = 14;
const BLOCKED_ATTENTION_DAYS = 7;

interface ProjectRow {
  id: string;
  key: string;
  name: string;
  status: "PLANNING" | "ACTIVE" | "ON_HOLD" | "COMPLETED" | "ARCHIVED";
  priority: string;
  target_date: Date | null;
  health_override: "HEALTHY" | "AT_RISK" | "DELAYED" | "ON_HOLD" | "COMPLETED" | null;
  health_note: string | null;
  department_id: string;
  department: string;
  owner_id: string;
  first_name: string;
  last_name: string;
  total: number;
  done: number;
  blocked: number;
  overdue: number;
  severe: number;
  points: number;
  done_points: number;
  created: number;
  completed: number;
  due_completed: number;
  on_time: number;
}

/** The most people one table lists. Beyond it the reader narrows by department or team. */
const PEOPLE_LIMIT = 500;

interface Audience {
  /** Departments where the caller holds the delivery-insight permission. Empty when they hold it nowhere. */
  admin: Scope;
  ledTeams: Array<{ id: string; name: string; departmentId: string }>;
  work: Scope;
}

const HEALTH_ORDER: Record<string, number> = { DELAYED: 0, AT_RISK: 1, HEALTHY: 2, ON_HOLD: 3, COMPLETED: 4 };

function hours(seconds: number | null): number | null {
  return seconds === null ? null : round1(seconds / 3600);
}

function rate(met: number, measured: number): number | null {
  return measured === 0 ? null : Math.round((met / measured) * 100);
}

@Injectable()
export class InsightsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: AccessService,
    private readonly audit: AuditService,
  ) {}

  private today(): string {
    return kigaliDateKey(new Date());
  }

  /** One row of counts per project, computed by the database. No ticket is read into memory. */
  async projectRows(scope: Scope, range: Range, projectId?: string): Promise<ProjectRow[]> {
    const today = this.today();
    return this.prisma.$queryRaw<ProjectRow[]>(Prisma.sql`
      SELECT p.id, p.key, p.name, p.status::text AS status, p.priority::text AS priority, p.target_date,
        p.health_override::text AS health_override, p.health_note, p.department_id, d.name AS department,
        p.owner_id, u.first_name, u.last_name,
        COUNT(w.id)::int AS total,
        COUNT(w.id) FILTER (WHERE w.status IN ${DONE})::int AS done,
        COUNT(w.id) FILTER (WHERE w.status = 'BLOCKED')::int AS blocked,
        COUNT(w.id) FILTER (WHERE w.status NOT IN ${DONE} AND w.due_date < ${today}::date)::int AS overdue,
        COUNT(w.id) FILTER (
          WHERE w.status NOT IN ${DONE} AND w.priority IN ('CRITICAL', 'HIGH')
            AND (w.status = 'BLOCKED' OR w.due_date < ${today}::date)
        )::int AS severe,
        COALESCE(SUM(w.complexity), 0)::int AS points,
        COALESCE(SUM(w.complexity) FILTER (WHERE w.status IN ${DONE}), 0)::int AS done_points,
        COUNT(w.id) FILTER (WHERE w.created_at >= ${stamp(range.from)} AND w.created_at <= ${stamp(range.to)})::int AS created,
        COUNT(w.id) FILTER (WHERE w.completed_at >= ${stamp(range.from)} AND w.completed_at <= ${stamp(range.to)})::int AS completed,
        COUNT(w.id) FILTER (
          WHERE w.completed_at >= ${stamp(range.from)} AND w.completed_at <= ${stamp(range.to)} AND w.due_date IS NOT NULL
        )::int AS due_completed,
        COUNT(w.id) FILTER (
          WHERE w.completed_at >= ${stamp(range.from)} AND w.completed_at <= ${stamp(range.to)} AND w.due_date IS NOT NULL
            AND w.completed_at < ${dueEnd("w.due_date")}
        )::int AS on_time
      FROM projects p
      JOIN departments d ON d.id = p.department_id
      JOIN users u ON u.id = p.owner_id
      LEFT JOIN work_items w ON w.project_id = p.id
      WHERE ${inDepartments(scope, "p.department_id")} ${projectId ? Prisma.sql`AND p.id = ${projectId}::uuid` : Prisma.empty}
      GROUP BY p.id, d.name, u.first_name, u.last_name
      ORDER BY p.name
    `);
  }

  private presentProject(row: ProjectRow) {
    const open = row.total - row.done;
    const assessed = assessFromCounts({
      status: row.status,
      healthOverride: row.health_override,
      healthNote: row.health_note,
      open,
      overdue: row.overdue,
      blocked: row.blocked,
      severe: row.severe,
      completedComplexity: row.done_points,
      totalComplexity: row.points,
    });
    const targetPassed = row.target_date !== null && kigaliDateKey(row.target_date) < this.today() && (row.status === "ACTIVE" || row.status === "PLANNING");
    const reasons: string[] = [];
    if (row.status !== "COMPLETED" && row.status !== "ARCHIVED" && row.status !== "ON_HOLD") {
      if (row.severe > 0) reasons.push(`${row.severe} critical or high-priority ${row.severe === 1 ? "ticket is" : "tickets are"} overdue or blocked`);
      if (row.overdue > 0) reasons.push(`${row.overdue} overdue`);
      if (row.blocked > 0) reasons.push(`${row.blocked} blocked`);
      if (targetPassed) reasons.push("The target date has passed");
    }
    return {
      id: row.id,
      key: row.key,
      name: row.name,
      status: row.status,
      priority: row.priority,
      departmentId: row.department_id,
      department: row.department,
      ownerId: row.owner_id,
      owner: `${row.first_name} ${row.last_name}`,
      targetDate: row.target_date,
      health: assessed.health,
      automatic: assessed.automatic,
      override: assessed.override,
      note: assessed.note,
      factors: assessed.factors,
      progress: assessed.progress,
      total: row.total,
      done: row.done,
      open,
      blocked: row.blocked,
      overdue: row.overdue,
      points: row.points,
      donePoints: row.done_points,
      created: row.created,
      completed: row.completed,
      needsAttention: assessed.health === "DELAYED" || assessed.health === "AT_RISK" || targetPassed,
      reasons,
    };
  }

  private async departments(actorId: string, permission: string, departmentId?: string): Promise<Scope> {
    const scope = await this.access.departmentScope(actorId, permission);
    if (departmentId) {
      await this.access.assert(actorId, permission, { departmentId });
      return [departmentId];
    }
    return scope;
  }

  /** Every project the caller may see, with the tickets and weeks that explain them. */
  async portfolio(actorId: string, query: { departmentId?: string; from?: string; to?: string }) {
    const scope = await this.departments(actorId, "reports.view", query.departmentId);
    const range = resolveRange(query.from, query.to);
    const today = this.today();
    const [rows, created, resolved, blockedRows, overdueRows, unassigned] = await Promise.all([
      this.projectRows(scope, range),
      this.weekly(scope, "w.created_at", range),
      this.weekly(scope, "w.completed_at", range),
      this.prisma.$queryRaw<Array<{ id: string; number: number; key: string; title: string; priority: string; project_id: string; project: string; since: Date | null }>>(Prisma.sql`
        SELECT w.id, w.number, p.key, w.title, w.priority::text AS priority, p.id AS project_id, p.name AS project, since.at AS since
        FROM work_items w
        JOIN projects p ON p.id = w.project_id
        LEFT JOIN LATERAL (
          SELECT MAX(h.created_at) AS at FROM work_item_history h
          WHERE h.work_item_id = w.id AND h.type = 'STATUS' AND h.to_value = 'BLOCKED'
        ) since ON TRUE
        WHERE w.status = 'BLOCKED' AND ${inDepartments(scope, "p.department_id")}
        ORDER BY since.at ASC NULLS LAST
        LIMIT 500
      `),
      this.prisma.$queryRaw<Array<{ id: string; number: number; key: string; title: string; priority: string; project_id: string; project: string; due_date: Date }>>(Prisma.sql`
        SELECT w.id, w.number, p.key, w.title, w.priority::text AS priority, p.id AS project_id, p.name AS project, w.due_date
        FROM work_items w
        JOIN projects p ON p.id = w.project_id
        WHERE w.status NOT IN ${DONE} AND w.due_date < ${today}::date AND ${inDepartments(scope, "p.department_id")}
        ORDER BY w.due_date ASC, w.created_at ASC
        LIMIT 10
      `),
      this.prisma.$queryRaw<Array<{ count: number }>>(Prisma.sql`
        SELECT COUNT(*)::int AS count
        FROM work_items w JOIN projects p ON p.id = w.project_id
        WHERE w.assignee_id IS NULL AND w.status NOT IN ${DONE} AND w.priority IN ('CRITICAL', 'HIGH') AND w.status <> 'BACKLOG'
          AND ${inDepartments(scope, "p.department_id")}
      `),
    ]);

    const projects = rows
      .map((row) => this.presentProject(row))
      .sort((left, right) => (HEALTH_ORDER[left.health] ?? 9) - (HEALTH_ORDER[right.health] ?? 9) || left.name.localeCompare(right.name));
    const byStatus: Record<string, number> = {};
    for (const row of rows) byStatus[row.status] = (byStatus[row.status] ?? 0) + 1;
    const dueCompleted = rows.reduce((sum, row) => sum + row.due_completed, 0);
    const onTime = rows.reduce((sum, row) => sum + row.on_time, 0);
    const now = Date.now();
    const blocked = blockedRows.map((row) => ({
      id: row.id,
      reference: `${row.key}-${row.number}`,
      title: row.title,
      priority: row.priority,
      projectId: row.project_id,
      project: row.project,
      days: row.since ? Math.floor((now - row.since.getTime()) / 86_400_000) : null,
    }));

    const weeks = weekKeys(range);
    const trend = weeks.map((period) => ({ period, created: created.get(period) ?? 0, resolved: resolved.get(period) ?? 0 }));
    return {
      message: "Portfolio overview retrieved.",
      data: {
        period: { from: range.fromKey, to: range.toKey, timezone: "Africa/Kigali" },
        totals: {
          projects: rows.length,
          byStatus,
          openTickets: rows.reduce((sum, row) => sum + row.total - row.done, 0),
          closedTickets: rows.reduce((sum, row) => sum + row.done, 0),
          blocked: rows.reduce((sum, row) => sum + row.blocked, 0),
          overdue: rows.reduce((sum, row) => sum + row.overdue, 0),
          created: rows.reduce((sum, row) => sum + row.created, 0),
          resolved: rows.reduce((sum, row) => sum + row.completed, 0),
          deliveryReliability: rate(onTime, dueCompleted),
          reliabilityBasis: dueCompleted,
        },
        trend,
        projects,
        attention: {
          projects: projects.filter((project) => project.needsAttention).map((project) => ({ id: project.id, key: project.key, name: project.name, health: project.health, reasons: project.reasons })),
          blockedTickets: blocked.slice(0, 10),
          blockedOverWeek: blocked.filter((ticket) => ticket.days !== null && ticket.days >= BLOCKED_ATTENTION_DAYS).length,
          overdueTickets: overdueRows.map((row) => ({ id: row.id, reference: `${row.key}-${row.number}`, title: row.title, priority: row.priority, projectId: row.project_id, project: row.project, dueDate: row.due_date })),
          unassignedUrgent: unassigned[0]?.count ?? 0,
        },
      },
    };
  }

  /** Tickets created or finished per week, as a map from the Monday of the week. */
  private async weekly(scope: Scope, column: "w.created_at" | "w.completed_at", range: Range, projectId?: string) {
    const rows = await this.prisma.$queryRaw<Array<{ period: string; count: number }>>(Prisma.sql`
      SELECT to_char(date_trunc('week', ${local(column)}), 'YYYY-MM-DD') AS period, COUNT(*)::int AS count
      FROM work_items w JOIN projects p ON p.id = w.project_id
      WHERE ${Prisma.raw(column)} >= ${stamp(range.from)} AND ${Prisma.raw(column)} <= ${stamp(range.to)}
        AND ${inDepartments(scope, "p.department_id")} ${projectId ? Prisma.sql`AND w.project_id = ${projectId}::uuid` : Prisma.empty}
      GROUP BY 1
    `);
    return new Map(rows.map((row) => [row.period, row.count]));
  }

  async management(actorId: string, query: { from?: string; to?: string }) {
    const scope = await this.access.departmentScope(actorId, "reports.view");
    const range = resolveRange(query.from, query.to);
    const departments = await this.prisma.department.findMany({
      where: scope === "all" ? {} : { id: { in: scope } },
      orderBy: { name: "asc" },
      select: { id: true, name: true },
    });
    const projects = (await this.projectRows(scope, range)).map((row) => this.presentProject(row));
    return {
      message: "Management report retrieved.",
      data: {
        period: { from: range.fromKey, to: range.toKey, timezone: "Africa/Kigali" },
        disclaimer: "Department summaries omit individual assignments and task-level detail.",
        departments: departments.map((department) => {
          const owned = projects.filter((project) => project.departmentId === department.id);
          return {
            departmentId: department.id,
            department: department.name,
            activeProjects: owned.filter((project) => project.status === "ACTIVE").length,
            overdue: owned.reduce((sum, project) => sum + project.overdue, 0),
            blocked: owned.reduce((sum, project) => sum + project.blocked, 0),
            health: rollup(owned.map((project) => project.health)),
            completed: owned.reduce((sum, project) => sum + project.completed, 0),
          };
        }),
      },
    };
  }

  /** Counts, flow, cycle time, and deadlines for one project. */
  async projectOverview(actorId: string, projectId: string, query: { from?: string; to?: string }) {
    const scope = await this.access.departmentScope(actorId, "tasks.view");
    const project = await this.prisma.project.findFirst({
      where: { id: projectId, ...(scope === "all" ? {} : { departmentId: { in: scope } }) },
      select: { id: true, key: true },
    });
    if (!project) throw new NotFoundException("Project not found.");
    const range = resolveRange(query.from, query.to);
    const today = this.today();
    const onProject = Prisma.sql`w.project_id = ${projectId}::uuid`;

    const [rows, byStatus, byPriority, workload, created, resolved, flow, cycle, cyclePoints, stages, reopened, blocked, upcoming, overdue, sprint, recent] = await Promise.all([
      this.projectRows(scope, range, projectId),
      this.prisma.$queryRaw<Array<{ key: string; count: number }>>(Prisma.sql`
        SELECT w.status::text AS key, COUNT(*)::int AS count FROM work_items w WHERE ${onProject} GROUP BY w.status
      `),
      this.prisma.$queryRaw<Array<{ key: string; count: number }>>(Prisma.sql`
        SELECT w.priority::text AS key, COUNT(*)::int AS count FROM work_items w WHERE ${onProject} AND w.status NOT IN ${DONE} GROUP BY w.priority
      `),
      this.prisma.$queryRaw<Array<{ id: string | null; first_name: string | null; last_name: string | null; open: number; in_progress: number; blocked: number; overdue: number; points: number }>>(Prisma.sql`
        SELECT u.id, u.first_name, u.last_name,
          COUNT(*)::int AS open,
          COUNT(*) FILTER (WHERE w.status IN ('IN_PROGRESS', 'IN_REVIEW'))::int AS in_progress,
          COUNT(*) FILTER (WHERE w.status = 'BLOCKED')::int AS blocked,
          COUNT(*) FILTER (WHERE w.due_date < ${today}::date)::int AS overdue,
          COALESCE(SUM(w.complexity), 0)::int AS points
        FROM work_items w LEFT JOIN users u ON u.id = w.assignee_id
        WHERE ${onProject} AND w.status NOT IN ${DONE}
        GROUP BY u.id, u.first_name, u.last_name
        ORDER BY (u.id IS NULL), lower(u.last_name), lower(u.first_name)
      `),
      this.weekly(scope, "w.created_at", range, projectId),
      this.weekly(scope, "w.completed_at", range, projectId),
      this.prisma.$queryRaw<Array<{ day: string; status: string; count: number }>>(Prisma.sql`
        WITH spans AS (
          SELECT h.work_item_id, h.to_value AS status, ${local("h.created_at")}::date AS start_day,
            LEAD(h.created_at) OVER (PARTITION BY h.work_item_id ORDER BY h.created_at, h.id) AS next_at
          FROM work_item_history h
          WHERE h.project_id = ${projectId}::uuid AND h.type IN ('CREATED', 'STATUS')
        )
        SELECT to_char(d.day, 'YYYY-MM-DD') AS day, s.status, COUNT(*)::int AS count
        FROM generate_series(${range.fromKey}::date, ${range.toKey}::date, interval '1 day') AS d(day)
        JOIN spans s ON s.start_day <= d.day::date AND (s.next_at IS NULL OR ${local("s.next_at")}::date > d.day::date)
        GROUP BY d.day, s.status
      `),
      this.cycleSummary(Prisma.sql`w.project_id = ${projectId}::uuid`, range),
      this.cyclePoints(Prisma.sql`w.project_id = ${projectId}::uuid`, range),
      this.prisma.$queryRaw<Array<{ status: string; visits: number; median: number | null; average: number | null }>>(Prisma.sql`
        WITH steps AS (
          SELECT h.to_value AS status, h.created_at,
            LEAD(h.created_at) OVER (PARTITION BY h.work_item_id ORDER BY h.created_at, h.id) AS next_at
          FROM work_item_history h
          WHERE h.project_id = ${projectId}::uuid AND h.type IN ('CREATED', 'STATUS')
        )
        SELECT status, COUNT(*)::int AS visits,
          percentile_cont(0.5) WITHIN GROUP (ORDER BY EXTRACT(EPOCH FROM (next_at - created_at))::float8)::float8 AS median,
          AVG(EXTRACT(EPOCH FROM (next_at - created_at))::float8)::float8 AS average
        FROM steps
        WHERE next_at IS NOT NULL AND next_at >= ${stamp(range.from)} AND next_at <= ${stamp(range.to)} AND status NOT IN ${DONE}
        GROUP BY status
      `),
      this.prisma.$queryRaw<Array<{ count: number }>>(Prisma.sql`
        SELECT COUNT(DISTINCT h.work_item_id)::int AS count
        FROM work_item_history h
        WHERE h.project_id = ${projectId}::uuid AND h.type = 'STATUS' AND h.from_value IN ${DONE} AND h.to_value NOT IN ${DONE}
          AND h.created_at >= ${stamp(range.from)} AND h.created_at <= ${stamp(range.to)}
      `),
      this.blockedTickets(Prisma.sql`w.project_id = ${projectId}::uuid`, 20),
      this.prisma.workItem.findMany({
        where: { projectId, status: { notIn: ["DONE", "RESOLVED", "CLOSED"] }, dueDate: { gte: parseKigaliDate(today), lt: new Date(parseKigaliDate(today).getTime() + 15 * 86_400_000) } },
        orderBy: [{ dueDate: "asc" }, { createdAt: "asc" }],
        take: 10,
        select: { id: true, number: true, title: true, dueDate: true, priority: true, assignee: person },
      }),
      this.prisma.workItem.findMany({
        where: { projectId, status: { notIn: ["DONE", "RESOLVED", "CLOSED"] }, dueDate: { lt: parseKigaliDate(today) } },
        orderBy: [{ dueDate: "asc" }, { createdAt: "asc" }],
        take: 10,
        select: { id: true, number: true, title: true, dueDate: true, priority: true, assignee: person },
      }),
      this.burndown(projectId, today),
      this.prisma.workItemHistory.findMany({
        where: { projectId },
        orderBy: { createdAt: "desc" },
        take: 10,
        include: { actor: person, toUser: person, workItem: { select: { number: true, project: { select: { key: true } } } } },
      }),
    ]);

    const summary = rows[0];
    if (!summary) throw new NotFoundException("Project not found.");
    const statusCounts = Object.fromEntries(byStatus.map((row) => [row.key, row.count]));
    const present = this.presentProject(summary);
    const weeks = weekKeys(range);
    const days = dayKeys(range);
    const reference = (number: number) => `${project.key}-${number}`;
    const asTicket = (item: { id: string; number: number; title: string; dueDate: Date | null; priority: string; assignee: { id: string; firstName: string; lastName: string } | null }) => ({
      id: item.id,
      reference: reference(item.number),
      title: item.title,
      dueDate: item.dueDate,
      priority: item.priority,
      assignee: item.assignee ? `${item.assignee.firstName} ${item.assignee.lastName}` : null,
    });

    return {
      message: "Project overview retrieved.",
      data: {
        period: { from: range.fromKey, to: range.toKey, timezone: "Africa/Kigali" },
        summary: present,
        byStatus: statusCounts,
        byPriority: Object.fromEntries(byPriority.map((row) => [row.key, row.count])),
        wip: { inProgress: statusCounts.IN_PROGRESS ?? 0, inReview: statusCounts.IN_REVIEW ?? 0, blocked: statusCounts.BLOCKED ?? 0 },
        workload: {
          disclaimer: "Open work shows how work is spread. It is not a performance score and must not be used to rank people.",
          people: workload.map((row) => ({
            userId: row.id,
            name: row.id ? `${row.first_name} ${row.last_name}` : null,
            open: row.open,
            inProgress: row.in_progress,
            blocked: row.blocked,
            overdue: row.overdue,
            points: row.points,
          })),
        },
        createdVersusResolved: weeks.map((period) => ({ period, created: created.get(period) ?? 0, resolved: resolved.get(period) ?? 0 })),
        cumulativeFlow: pivotFlow(flow, days),
        cycleTime: {
          finished: cycle.finished,
          measured: cycle.measured,
          medianDays: round1(cycle.median),
          p85Days: round1(cycle.p85),
          averageDays: round1(cycle.average),
          leadTimeMedianDays: round1(cycle.leadMedian),
          tickets: cyclePoints.map((point) => ({ id: point.id, reference: reference(point.number), title: point.title, completedAt: point.completed_at, days: round1(point.cycle_days) })),
        },
        timeInStage: stages.map((row) => ({ status: row.status, visits: row.visits, medianHours: hours(row.median), averageHours: hours(row.average) })),
        reopened: reopened[0]?.count ?? 0,
        blockedTickets: blocked.map((row) => ({ ...row, reference: reference(row.number) })),
        upcoming: upcoming.map(asTicket),
        overdue: overdue.map(asTicket),
        burndown: sprint,
        recentActivity: recent.map((entry) => ({
          id: entry.id,
          message: describeActivity(entry),
          actor: `${entry.actor.firstName} ${entry.actor.lastName}`,
          createdAt: entry.createdAt,
        })),
      },
    };
  }

  private cycleBase(where: Prisma.Sql, range: Range) {
    return Prisma.sql`
      WITH finished AS (
        SELECT w.id, w.number, w.title, w.priority::text AS priority, w.complexity, w.completed_at, w.created_at, p.key
        FROM work_items w JOIN projects p ON p.id = w.project_id
        WHERE ${where} AND w.completed_at >= ${stamp(range.from)} AND w.completed_at <= ${stamp(range.to)}
      ), started AS (
        SELECT h.work_item_id, MIN(h.created_at) AS at
        FROM work_item_history h
        WHERE h.type = 'STATUS' AND h.to_value = 'IN_PROGRESS' AND h.work_item_id IN (SELECT id FROM finished)
        GROUP BY h.work_item_id
      ), measured AS (
        SELECT f.*,
          GREATEST(0, EXTRACT(EPOCH FROM (f.completed_at - s.at)) / 86400.0)::float8 AS cycle_days,
          GREATEST(0, EXTRACT(EPOCH FROM (f.completed_at - f.created_at)) / 86400.0)::float8 AS lead_days
        FROM finished f LEFT JOIN started s ON s.work_item_id = f.id
      )`;
  }

  /** Cycle time runs from the first time a ticket entered In progress to its completion. */
  private async cycleSummary(where: Prisma.Sql, range: Range) {
    const base = this.cycleBase(where, range);
    const rows = await this.prisma.$queryRaw<Array<{ finished: number; measured: number; median: number | null; p85: number | null; average: number | null; lead_median: number | null }>>(Prisma.sql`
      ${base}
      SELECT COUNT(*)::int AS finished, COUNT(cycle_days)::int AS measured,
        percentile_cont(0.5) WITHIN GROUP (ORDER BY cycle_days)::float8 AS median,
        percentile_cont(0.85) WITHIN GROUP (ORDER BY cycle_days)::float8 AS p85,
        AVG(cycle_days)::float8 AS average,
        percentile_cont(0.5) WITHIN GROUP (ORDER BY lead_days)::float8 AS lead_median
      FROM measured
    `);
    const row = rows[0];
    return { finished: row?.finished ?? 0, measured: row?.measured ?? 0, median: row?.median ?? null, p85: row?.p85 ?? null, average: row?.average ?? null, leadMedian: row?.lead_median ?? null };
  }

  private async cyclePoints(where: Prisma.Sql, range: Range) {
    const base = this.cycleBase(where, range);
    return this.prisma.$queryRaw<Array<{ id: string; number: number; title: string; completed_at: Date; cycle_days: number }>>(Prisma.sql`
      ${base}
      SELECT id, number, title, completed_at, cycle_days::float8 AS cycle_days
      FROM measured WHERE cycle_days IS NOT NULL
      ORDER BY completed_at DESC
      LIMIT 200
    `);
  }

  private blockedTickets(where: Prisma.Sql, limit: number) {
    return this.prisma
      .$queryRaw<Array<{ id: string; number: number; title: string; priority: string; since: Date | null }>>(Prisma.sql`
        SELECT w.id, w.number, w.title, w.priority::text AS priority, since.at AS since
        FROM work_items w
        LEFT JOIN LATERAL (
          SELECT MAX(h.created_at) AS at FROM work_item_history h
          WHERE h.work_item_id = w.id AND h.type = 'STATUS' AND h.to_value = 'BLOCKED'
        ) since ON TRUE
        WHERE w.status = 'BLOCKED' AND ${where}
        ORDER BY since.at ASC NULLS LAST
        LIMIT ${limit}
      `)
      .then((rows) =>
        rows.map((row) => ({
          id: row.id,
          number: row.number,
          title: row.title,
          priority: row.priority,
          days: row.since ? Math.floor((Date.now() - row.since.getTime()) / 86_400_000) : null,
        })),
      );
  }

  /** Remaining points per day in the active sprint, against a straight line to zero. */
  private async burndown(projectId: string, today: string) {
    const sprint = await this.prisma.sprint.findFirst({ where: { projectId, status: "ACTIVE" }, select: { id: true, name: true, startsOn: true, endsOn: true } });
    if (!sprint || !sprint.startsOn || !sprint.endsOn) return null;
    const startKey = kigaliDateKeyFromDate(sprint.startsOn);
    const endKey = kigaliDateKeyFromDate(sprint.endsOn);
    const rows = await this.prisma.$queryRaw<Array<{ day: string; remaining: number; total: number }>>(Prisma.sql`
      SELECT to_char(d.day, 'YYYY-MM-DD') AS day,
        COALESCE(SUM(w.complexity) FILTER (WHERE w.completed_at IS NULL OR ${local("w.completed_at")}::date > d.day::date), 0)::int AS remaining,
        COALESCE(SUM(w.complexity), 0)::int AS total
      FROM generate_series(${startKey}::date, LEAST(${endKey}::date, ${today}::date), interval '1 day') AS d(day)
      CROSS JOIN work_items w
      WHERE w.sprint_id = ${sprint.id}::uuid
      GROUP BY d.day
      ORDER BY d.day
    `);
    const all: string[] = [];
    for (let time = parseKigaliDate(startKey).getTime(); time <= parseKigaliDate(endKey).getTime(); time += 86_400_000) all.push(kigaliDateKey(new Date(time)));
    const ideal = idealBurndown(rows[0]?.total ?? 0, all);
    const remaining = new Map(rows.map((row) => [row.day, row.remaining]));
    return {
      sprint: { id: sprint.id, name: sprint.name, startsOn: startKey, endsOn: endKey },
      committed: rows[0]?.total ?? 0,
      note: "Points are those of the tickets now in the sprint. A ticket added after the start counts from the first day.",
      days: ideal.map((point) => ({ date: point.date, ideal: point.ideal, remaining: remaining.get(point.date) ?? null })),
    };
  }

  /** Work spread over a team's members. Open work shows load. It is not a score. */
  async team(actorId: string, teamId: string) {
    const team = await this.prisma.team.findUnique({ where: { id: teamId }, include: { department: true } });
    if (!team) throw new NotFoundException("Team not found.");
    await this.access.assert(actorId, "tasks.view", { departmentId: team.departmentId });
    const today = this.today();
    const rows = await this.prisma.$queryRaw<Array<{ id: string; first_name: string; last_name: string; open: number; in_progress: number; blocked: number; overdue: number; points: number }>>(Prisma.sql`
      SELECT u.id, u.first_name, u.last_name,
        COUNT(w.id) FILTER (WHERE w.status NOT IN ${DONE})::int AS open,
        COUNT(w.id) FILTER (WHERE w.status IN ('IN_PROGRESS', 'IN_REVIEW'))::int AS in_progress,
        COUNT(w.id) FILTER (WHERE w.status = 'BLOCKED')::int AS blocked,
        COUNT(w.id) FILTER (WHERE w.status NOT IN ${DONE} AND w.due_date < ${today}::date)::int AS overdue,
        COALESCE(SUM(w.complexity) FILTER (WHERE w.status NOT IN ${DONE}), 0)::int AS points
      FROM team_memberships tm
      JOIN users u ON u.id = tm.user_id
      LEFT JOIN work_items w ON w.assignee_id = u.id AND w.project_id IN (SELECT id FROM projects WHERE department_id = ${team.departmentId}::uuid)
      WHERE tm.team_id = ${teamId}::uuid
      GROUP BY u.id, u.first_name, u.last_name
      ORDER BY lower(u.last_name), lower(u.first_name)
    `);
    return {
      message: "Team dashboard retrieved.",
      data: {
        team: { id: team.id, name: team.name, department: team.department.name },
        disclaimer: "Open work shows current workload. It is not a performance score and must not be used to rank people.",
        members: rows.map((row) => ({ userId: row.id, name: `${row.first_name} ${row.last_name}`, open: row.open, inProgress: row.in_progress, blocked: row.blocked, overdue: row.overdue, points: row.points })),
        blocked: rows.reduce((sum, row) => sum + row.blocked, 0),
        overdue: rows.reduce((sum, row) => sum + row.overdue, 0),
      },
    };
  }

  /**
   * Whom the caller may see delivery figures for. Administrators hold the permission for whole departments.
   * A team lead holds no such permission but sees the members of the teams they lead, and nobody else.
   * `work` is where the figures are counted: the departments of both.
   */
  private async audience(actorId: string): Promise<Audience> {
    const [grants, ledTeams] = await Promise.all([
      this.access.grantsFor(actorId),
      this.prisma.team.findMany({ where: { leaderId: actorId }, select: { id: true, name: true, departmentId: true }, orderBy: { name: "asc" } }),
    ]);
    const admin = visibleDepartmentIds(grants, "performance.view");
    if (admin !== "all" && admin.length === 0 && ledTeams.length === 0) {
      throw new ForbiddenException("You do not have permission to perform this action.");
    }
    const work: Scope = admin === "all" ? "all" : [...new Set([...admin, ...ledTeams.map((team) => team.departmentId)])];
    return { admin, ledTeams, work };
  }

  /**
   * Everyone in one table for a period: what each person finished, how much of it was on time, and what they hold now.
   * One aggregate pass for all of them. Listed by name, sortable by the reader, never ranked or scored.
   */
  async people(actorId: string, query: { departmentId?: string; teamId?: string; from?: string; to?: string }) {
    const audience = await this.audience(actorId);
    const mayDepartment = (id: string) => audience.admin === "all" || audience.admin.includes(id);
    if (query.departmentId && !mayDepartment(query.departmentId) && !audience.ledTeams.some((team) => team.departmentId === query.departmentId)) {
      throw new NotFoundException("Department not found.");
    }
    if (query.teamId) {
      const team = await this.prisma.team.findUnique({ where: { id: query.teamId }, select: { id: true, departmentId: true } });
      if (!team || !(mayDepartment(team.departmentId) || audience.ledTeams.some((led) => led.id === team.id))) throw new NotFoundException("Team not found.");
    }
    const range = resolveRange(query.from, query.to);
    const today = this.today();
    const finished = Prisma.sql`w.completed_at >= ${stamp(range.from)} AND w.completed_at <= ${stamp(range.to)}`;
    const narrow = [
      query.departmentId ? Prisma.sql`AND u.id IN (SELECT user_id FROM department_memberships WHERE department_id = ${query.departmentId}::uuid)` : Prisma.empty,
      query.teamId ? Prisma.sql`AND u.id IN (SELECT user_id FROM team_memberships WHERE team_id = ${query.teamId}::uuid)` : Prisma.empty,
    ];
    const rows = await this.prisma.$queryRaw<Array<{ id: string; first_name: string; last_name: string; delivered: number; points: number; due: number; on_time: number; open: number; blocked: number; overdue: number }>>(Prisma.sql`
      SELECT u.id, u.first_name, u.last_name,
        COUNT(w.id) FILTER (WHERE ${finished})::int AS delivered,
        COALESCE(SUM(w.complexity) FILTER (WHERE ${finished}), 0)::int AS points,
        COUNT(w.id) FILTER (WHERE ${finished} AND w.due_date IS NOT NULL)::int AS due,
        COUNT(w.id) FILTER (WHERE ${finished} AND w.due_date IS NOT NULL AND w.completed_at < ${dueEnd("w.due_date")})::int AS on_time,
        COUNT(w.id) FILTER (WHERE w.status NOT IN ${DONE})::int AS open,
        COUNT(w.id) FILTER (WHERE w.status = 'BLOCKED')::int AS blocked,
        COUNT(w.id) FILTER (WHERE w.status NOT IN ${DONE} AND w.due_date < ${today}::date)::int AS overdue
      FROM users u
      LEFT JOIN work_items w ON w.assignee_id = u.id
        AND (w.status NOT IN ${DONE} OR w.completed_at >= ${stamp(range.from)})
        AND w.project_id IN (SELECT p.id FROM projects p WHERE ${inDepartments(audience.work, "p.department_id")})
      WHERE u.status = 'ACTIVE' AND u.id IN (${this.visiblePeople(audience)}) ${narrow[0]} ${narrow[1]}
      GROUP BY u.id, u.first_name, u.last_name
      ORDER BY lower(u.last_name), lower(u.first_name), u.id
      LIMIT ${PEOPLE_LIMIT + 1}
    `);
    const [teams, departments] = await Promise.all([
      this.prisma.team.findMany({
        where: audience.admin === "all" ? {} : { OR: [{ departmentId: { in: audience.admin } }, { id: { in: audience.ledTeams.map((team) => team.id) } }] },
        select: { id: true, name: true, departmentId: true },
        orderBy: { name: "asc" },
      }),
      this.prisma.department.findMany({
        where: audience.work === "all" ? {} : { id: { in: audience.work } },
        select: { id: true, name: true },
        orderBy: { name: "asc" },
      }),
    ]);
    await this.audit.record({
      actorId,
      action: "insights.people.view",
      resourceType: "user",
      metadata: { from: range.fromKey, to: range.toKey, departmentId: query.departmentId ?? null, teamId: query.teamId ?? null },
    });
    return {
      message: "People retrieved.",
      data: {
        period: { from: range.fromKey, to: range.toKey, timezone: "Africa/Kigali" },
        disclaimer: "Listed by name. Tickets differ in size, risk, and how much help they need, so these figures are not a ranking. Compare a person with their own earlier periods.",
        truncated: rows.length > PEOPLE_LIMIT,
        people: rows.slice(0, PEOPLE_LIMIT).map((row) => ({
          userId: row.id,
          name: `${row.first_name} ${row.last_name}`,
          finished: row.delivered,
          points: row.points,
          onTimeRate: rate(row.on_time, row.due),
          onTimeMeasured: row.due,
          open: row.open,
          blocked: row.blocked,
          overdue: row.overdue,
        })),
        filters: { teams, departments },
      },
    };
  }

  private visiblePeople(audience: Audience): Prisma.Sql {
    const parts: Prisma.Sql[] = [];
    if (audience.admin === "all" || audience.admin.length > 0) {
      parts.push(Prisma.sql`SELECT dm.user_id FROM department_memberships dm WHERE ${inDepartments(audience.admin, "dm.department_id")}`);
    }
    if (audience.ledTeams.length > 0) {
      parts.push(Prisma.sql`SELECT tm.user_id FROM team_memberships tm WHERE tm.team_id = ANY(${audience.ledTeams.map((team) => team.id)}::uuid[])`);
    }
    return Prisma.join(parts, " UNION ");
  }

  /**
   * Several dimensions of one person's delivery, each set against the same person's previous period.
   * There is no combined score and no comparison with other people. The view needs its own permission and is audited.
   */
  async person(actorId: string, userId: string, query: { from?: string; to?: string }) {
    const audience = await this.audience(actorId);
    const scope = audience.work;
    const [memberships, teamLinks, subject] = await Promise.all([
      this.prisma.departmentMembership.findMany({ where: { userId }, select: { departmentId: true } }),
      this.prisma.teamMembership.findMany({ where: { userId, teamId: { in: audience.ledTeams.map((team) => team.id) } }, select: { teamId: true } }),
      this.prisma.user.findUnique({ where: { id: userId }, select: { id: true, firstName: true, lastName: true } }),
    ]);
    const byDepartment = audience.admin === "all" || memberships.some((membership) => audience.admin.includes(membership.departmentId));
    const visible = byDepartment || teamLinks.length > 0;
    if (!subject || !visible) throw new NotFoundException("User not found.");
    const range = resolveRange(query.from, query.to);
    const previous = previousRange(range);
    const [current, before, ownership, weekly] = await Promise.all([
      this.periodMetrics(userId, scope, range),
      this.periodMetrics(userId, scope, previous),
      this.ownership(userId, scope),
      this.personWeeks(userId, scope, range),
    ]);
    await this.audit.record({
      actorId,
      action: "insights.person.view",
      resourceType: "user",
      resourceId: userId,
      metadata: { from: range.fromKey, to: range.toKey },
    });
    return {
      message: "Individual insight retrieved.",
      data: {
        user: { id: subject.id, name: `${subject.firstName} ${subject.lastName}` },
        period: { from: range.fromKey, to: range.toKey, timezone: "Africa/Kigali" },
        previousPeriod: { from: previous.fromKey, to: previous.toKey },
        current,
        previous: before,
        ownership,
        weekly,
        notes: [
          "These measures are shown together because no single one describes someone's work. There is no combined score.",
          "Compare a person with their own earlier periods. Do not compare people with each other: tickets differ in size, risk, and how much help they need.",
          "Counts of finished tickets depend on how work was split. Read them next to complexity and the number of tickets measured.",
          "Each view of this page is recorded in the audit log.",
        ],
      },
    };
  }

  private async periodMetrics(userId: string, scope: Scope, range: Range) {
    const mine = Prisma.sql`w.assignee_id = ${userId}::uuid AND ${inDepartments(scope, "p.department_id")}`;
    const [delivery, cycle, reopened, review] = await Promise.all([
      this.prisma.$queryRaw<Array<{ delivered: number; points: number; average: number | null; high: number; due: number; on_time: number }>>(Prisma.sql`
        SELECT COUNT(*)::int AS delivered, COALESCE(SUM(w.complexity), 0)::int AS points, AVG(w.complexity)::float8 AS average,
          COUNT(*) FILTER (WHERE w.complexity >= 4)::int AS high,
          COUNT(*) FILTER (WHERE w.due_date IS NOT NULL)::int AS due,
          COUNT(*) FILTER (WHERE w.due_date IS NOT NULL AND w.completed_at < ${dueEnd("w.due_date")})::int AS on_time
        FROM work_items w JOIN projects p ON p.id = w.project_id
        WHERE ${mine} AND w.completed_at >= ${stamp(range.from)} AND w.completed_at <= ${stamp(range.to)}
      `),
      this.cycleSummary(mine, range),
      this.prisma.$queryRaw<Array<{ count: number }>>(Prisma.sql`
        SELECT COUNT(DISTINCT h.work_item_id)::int AS count
        FROM work_item_history h
        JOIN work_items w ON w.id = h.work_item_id
        JOIN projects p ON p.id = w.project_id
        WHERE ${mine} AND h.type = 'STATUS' AND h.from_value IN ${DONE} AND h.to_value NOT IN ${DONE}
          AND h.created_at >= ${stamp(range.from)} AND h.created_at <= ${stamp(range.to)}
      `),
      this.prisma.$queryRaw<Array<{ visits: number; median: number | null }>>(Prisma.sql`
        WITH steps AS (
          SELECT h.to_value AS status, h.created_at,
            LEAD(h.created_at) OVER (PARTITION BY h.work_item_id ORDER BY h.created_at, h.id) AS next_at
          FROM work_item_history h
          JOIN work_items w ON w.id = h.work_item_id
          JOIN projects p ON p.id = w.project_id
          WHERE ${mine} AND h.type IN ('CREATED', 'STATUS')
        )
        SELECT COUNT(*)::int AS visits,
          percentile_cont(0.5) WITHIN GROUP (ORDER BY EXTRACT(EPOCH FROM (next_at - created_at))::float8)::float8 AS median
        FROM steps
        WHERE status = 'IN_REVIEW' AND next_at IS NOT NULL AND next_at >= ${stamp(range.from)} AND next_at <= ${stamp(range.to)}
      `),
    ]);
    const row = delivery[0];
    return {
      delivered: { count: row?.delivered ?? 0, points: row?.points ?? 0 },
      complexity: { average: round1(row?.average ?? null), highComplexity: row?.high ?? 0 },
      reliability: { measured: row?.due ?? 0, onTime: row?.on_time ?? 0, rate: rate(row?.on_time ?? 0, row?.due ?? 0) },
      cycleTime: { measured: cycle.measured, medianDays: round1(cycle.median), p85Days: round1(cycle.p85) },
      reopened: reopened[0]?.count ?? 0,
      reviewTurnaround: { visits: review[0]?.visits ?? 0, medianHours: hours(review[0]?.median ?? null) },
    };
  }

  /** Where the person's open work stands now. */
  private async ownership(userId: string, scope: Scope) {
    const today = this.today();
    const rows = await this.prisma.$queryRaw<Array<{ open: number; blocked: number; overdue: number; stale: number }>>(Prisma.sql`
      SELECT COUNT(*)::int AS open,
        COUNT(*) FILTER (WHERE w.status = 'BLOCKED')::int AS blocked,
        COUNT(*) FILTER (WHERE w.due_date < ${today}::date)::int AS overdue,
        COUNT(*) FILTER (WHERE w.status <> 'BACKLOG' AND w.status <> 'BLOCKED' AND w.updated_at < (now() AT TIME ZONE 'UTC') - make_interval(days => ${STALE_DAYS}))::int AS stale
      FROM work_items w JOIN projects p ON p.id = w.project_id
      WHERE w.assignee_id = ${userId}::uuid AND w.status NOT IN ${DONE} AND ${inDepartments(scope, "p.department_id")}
    `);
    const row = rows[0];
    return { open: row?.open ?? 0, blocked: row?.blocked ?? 0, overdue: row?.overdue ?? 0, staleDays: STALE_DAYS, stale: row?.stale ?? 0 };
  }

  /** Twelve weeks ending with the period, so a person's recent weeks sit against their own earlier weeks. */
  private async personWeeks(userId: string, scope: Scope, range: Range) {
    const weeks = lastWeeks(range.toKey, 12);
    const rows = await this.prisma.$queryRaw<Array<{ period: string; delivered: number; points: number; due: number; on_time: number }>>(Prisma.sql`
      SELECT to_char(date_trunc('week', ${local("w.completed_at")}), 'YYYY-MM-DD') AS period,
        COUNT(*)::int AS delivered, COALESCE(SUM(w.complexity), 0)::int AS points,
        COUNT(*) FILTER (WHERE w.due_date IS NOT NULL)::int AS due,
        COUNT(*) FILTER (WHERE w.due_date IS NOT NULL AND w.completed_at < ${dueEnd("w.due_date")})::int AS on_time
      FROM work_items w JOIN projects p ON p.id = w.project_id
      WHERE w.assignee_id = ${userId}::uuid AND ${inDepartments(scope, "p.department_id")}
        AND w.completed_at >= ${stamp(parseKigaliDate(weeks[0]))} AND w.completed_at <= ${stamp(range.to)}
      GROUP BY 1
    `);
    const byWeek = new Map(rows.map((row) => [row.period, row]));
    return weeks.map((period) => {
      const row = byWeek.get(period);
      return { period, delivered: row?.delivered ?? 0, points: row?.points ?? 0, onTimeRate: rate(row?.on_time ?? 0, row?.due ?? 0), measured: row?.due ?? 0 };
    });
  }
}

function kigaliDateKeyFromDate(date: Date): string {
  // `date` columns come back as UTC midnight, which is already the calendar day that was stored.
  return date.toISOString().slice(0, 10);
}

function rollup(values: string[]): string {
  if (values.length === 0) return "HEALTHY";
  if (values.includes("DELAYED")) return "DELAYED";
  if (values.includes("AT_RISK")) return "AT_RISK";
  if (values.every((value) => value === "COMPLETED")) return "COMPLETED";
  if (values.every((value) => value === "ON_HOLD")) return "ON_HOLD";
  return "HEALTHY";
}
