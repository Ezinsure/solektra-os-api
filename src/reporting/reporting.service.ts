import { Injectable, NotFoundException, UnprocessableEntityException } from "@nestjs/common";
import { ProjectHealth, WorkStatus } from "@prisma/client";
import { PrismaService } from "../database/prisma.service";
import { AccessService } from "../platform/access/access.service";
import { AuditService } from "../platform/audit/audit.service";
import { describeActivity } from "../engineering/activity";
import { assessProject, METRIC_DEFINITIONS } from "./metrics";
import { kigaliDateKey, kigaliStartOfDay, parseKigaliDate } from "./time";

const COMPLETE: WorkStatus[] = ["DONE", "RESOLVED", "CLOSED"];
const person = { select: { id: true, firstName: true, lastName: true } };

@Injectable()
export class ReportingService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: AccessService,
    private readonly audit: AuditService,
  ) {}

  definitions() {
    return { message: "Metric definitions retrieved.", data: METRIC_DEFINITIONS };
  }

  async personal(actorId: string) {
    const scope = await this.access.departmentScope(actorId, "tasks.view");
    const today = kigaliStartOfDay();
    const upcoming = new Date(today.getTime() + 7 * 24 * 60 * 60 * 1000);
    const department = scope === "all" ? {} : { project: { departmentId: { in: scope } } };
    const [assigned, reviews, activity] = await Promise.all([
      this.prisma.workItem.findMany({
        where: { assigneeId: actorId, status: { notIn: COMPLETE }, ...department },
        include: { project: { select: { key: true, name: true } } },
        orderBy: [{ dueDate: "asc" }, { updatedAt: "desc" }],
      }),
      this.prisma.contribution.findMany({
        where: {
          OR: [
            { reviewerId: actorId, status: "UNDER_REVIEW" },
            { authorId: actorId, status: "CHANGES_REQUESTED" },
          ],
        },
        orderBy: { updatedAt: "desc" },
        select: { id: true, title: true, status: true },
      }),
      this.prisma.workItemHistory.findMany({
        where: { OR: [{ actorId }, { workItem: { assigneeId: actorId } }] },
        orderBy: { createdAt: "desc" },
        take: 8,
        include: { actor: person, toUser: person, workItem: { select: { number: true, project: { select: { key: true } } } } },
      }),
    ]);
    const present = assigned.map((item) => ({
      id: item.id,
      reference: `${item.project.key}-${item.number}`,
      title: item.title,
      status: item.status,
      priority: item.priority,
      dueDate: item.dueDate,
      project: item.project.name,
    }));
    return {
      message: "Personal dashboard retrieved.",
      data: {
        assigned: present,
        overdue: present.filter((item) => item.dueDate && item.dueDate < today),
        upcoming: present.filter((item) => item.dueDate && item.dueDate >= today && item.dueDate < upcoming),
        blocked: present.filter((item) => item.status === "BLOCKED"),
        pendingReviews: reviews,
        recentActivity: activity.map((entry) => ({
          id: entry.id,
          message: describeActivity(entry),
          createdAt: entry.createdAt,
          actor: `${entry.actor.firstName} ${entry.actor.lastName}`,
        })),
      },
    };
  }

  async team(actorId: string, teamId: string) {
    const team = await this.prisma.team.findUnique({
      where: { id: teamId },
      include: { memberships: { include: { user: person } }, department: true },
    });
    if (!team) throw new NotFoundException("Team not found.");
    await this.access.assert(actorId, "tasks.view", { departmentId: team.departmentId });
    const items = await this.prisma.workItem.findMany({
      where: {
        assigneeId: { in: team.memberships.map((member) => member.userId) },
        project: { departmentId: team.departmentId },
      },
    });
    const today = kigaliStartOfDay();
    const members = team.memberships
      .map((member) => {
        const assigned = items.filter((item) => item.assigneeId === member.userId);
        const open = assigned.filter((item) => !COMPLETE.includes(item.status));
        return {
          userId: member.user.id,
          name: `${member.user.firstName} ${member.user.lastName}`,
          open: open.length,
          blocked: open.filter((item) => item.status === "BLOCKED").length,
          overdue: open.filter((item) => item.dueDate && item.dueDate < today).length,
        };
      })
      .sort((left, right) => left.name.localeCompare(right.name));
    return {
      message: "Team dashboard retrieved.",
      data: {
        team: { id: team.id, name: team.name, department: team.department.name },
        disclaimer: "Open work shows current workload. It is not a performance score and must not be used to rank people.",
        members,
        blocked: items.filter((item) => item.status === "BLOCKED").length,
        overdue: items.filter((item) => !COMPLETE.includes(item.status) && item.dueDate && item.dueDate < today).length,
      },
    };
  }

  async engineering(actorId: string, query: { departmentId?: string; from?: string; to?: string }) {
    await this.access.departmentScope(actorId, "tasks.view");
    const scope = await this.scopedDepartments(actorId, query.departmentId);
    const range = this.range(query.from, query.to);
    const projects = await this.prisma.project.findMany({
      where: { departmentId: { in: scope } },
      include: {
        owner: person,
        department: { select: { id: true, name: true } },
        items: true,
      },
      orderBy: { name: "asc" },
    });
    const assessed = projects.map((project) => ({
      id: project.id,
      key: project.key,
      name: project.name,
      status: project.status,
      owner: `${project.owner.firstName} ${project.owner.lastName}`,
      department: project.department.name,
      targetDate: project.targetDate,
      ...assessProject(project),
    }));
    const items = projects.flatMap((project) => project.items.map((item) => ({ ...item, project })));
    const today = kigaliStartOfDay();
    const overdue = items
      .filter((item) => !COMPLETE.includes(item.status) && item.dueDate && item.dueDate < today)
      .slice(0, 50)
      .map((item) => ({
        id: item.id,
        reference: `${item.project.key}-${item.number}`,
        title: item.title,
        dueDate: item.dueDate,
        projectId: item.project.id,
      }));
    const completedInRange = items.filter(
      (item) => item.completedAt && item.completedAt >= range.from && item.completedAt <= range.to,
    );
    const withDeadline = completedInRange.filter((item) => item.dueDate);
    const metDeadline = withDeadline.filter((item) => item.completedAt && item.dueDate && item.completedAt <= endOfKigaliDay(item.dueDate));
    return {
      message: "Engineering dashboard retrieved.",
      data: {
        period: { from: kigaliDateKey(range.from), to: kigaliDateKey(range.to), timezone: "Africa/Kigali" },
        activeProjects: projects.filter((project) => project.status === "ACTIVE").length,
        overdue: overdue.length,
        blocked: items.filter((item) => item.status === "BLOCKED").length,
        completed: completedInRange.length,
        deliveryReliability: withDeadline.length === 0 ? null : Math.round((metDeadline.length / withDeadline.length) * 100),
        projects: assessed,
        overdueItems: overdue,
        trends: this.trends(items, range),
      },
    };
  }

  async management(actorId: string, query: { from?: string; to?: string }) {
    const scope = await this.access.departmentScope(actorId, "reports.view");
    const departments = await this.prisma.department.findMany({
      where: scope === "all" ? {} : { id: { in: scope } },
      orderBy: { name: "asc" },
    });
    const projects = await this.prisma.project.findMany({
      where: { departmentId: { in: departments.map((department) => department.id) } },
      include: { items: { select: { status: true, priority: true, dueDate: true, complexity: true, completedAt: true } } },
    });
    const range = this.range(query.from, query.to);
    const summaries = departments.map((department) => {
      const owned = projects.filter((project) => project.departmentId === department.id);
      const health = owned.map((project) => assessProject(project));
      const items = owned.flatMap((project) => project.items);
      return {
        departmentId: department.id,
        department: department.name,
        activeProjects: owned.filter((project) => project.status === "ACTIVE").length,
        overdue: health.reduce((sum, project) => sum + project.overdueCount, 0),
        blocked: health.reduce((sum, project) => sum + project.blockedCount, 0),
        health: rollup(health.map((project) => project.health)),
        completed: items.filter((item) => item.completedAt && item.completedAt >= range.from && item.completedAt <= range.to).length,
      };
    });
    return {
      message: "Management report retrieved.",
      data: {
        period: { from: kigaliDateKey(range.from), to: kigaliDateKey(range.to), timezone: "Africa/Kigali" },
        disclaimer: "Department summaries omit individual assignments and task-level detail.",
        departments: summaries,
      },
    };
  }

  async exportReport(actorId: string, kind: "engineering" | "management", query: { departmentId?: string; from?: string; to?: string }) {
    await this.access.departmentScope(actorId, "reports.export");
    const csv =
      kind === "engineering"
        ? engineeringCsv((await this.engineering(actorId, query)).data)
        : managementCsv((await this.management(actorId, query)).data);
    await this.audit.record({
      actorId,
      action: "reports.export",
      resourceType: "report",
      metadata: { kind, from: query.from, to: query.to, departmentId: query.departmentId },
    });
    return { message: "Report exported.", data: { filename: `${kind}-report.csv`, csv } };
  }

  async setHealth(actorId: string, projectId: string, input: { health: ProjectHealth | null; note?: string }) {
    const project = await this.prisma.project.findUnique({ where: { id: projectId } });
    if (!project) throw new NotFoundException("Project not found.");
    await this.access.assert(actorId, "projects.update", { departmentId: project.departmentId });
    if (input.health && !input.note?.trim()) {
      throw new UnprocessableEntityException("A manual health assessment needs an explanation.");
    }
    const updated = await this.prisma.project.update({
      where: { id: projectId },
      data: { healthOverride: input.health, healthNote: input.health ? input.note!.trim() : null },
    });
    await this.audit.record({
      actorId,
      action: "projects.health",
      resourceType: "project",
      resourceId: projectId,
      departmentId: project.departmentId,
      metadata: { health: input.health },
    });
    return { message: "Project health recorded.", data: { id: updated.id, healthOverride: updated.healthOverride, healthNote: updated.healthNote } };
  }

  private async scopedDepartments(actorId: string, departmentId?: string) {
    const scope = await this.access.departmentScope(actorId, "reports.view");
    if (departmentId) {
      await this.access.assert(actorId, "reports.view", { departmentId });
      return [departmentId];
    }
    if (scope === "all") {
      const departments = await this.prisma.department.findMany({ select: { id: true } });
      return departments.map((department) => department.id);
    }
    return scope;
  }

  private range(from?: string, to?: string) {
    const end = to ? parseKigaliDate(to, true) : new Date();
    const start = from ? parseKigaliDate(from) : new Date(kigaliStartOfDay(end).getTime() - 29 * 24 * 60 * 60 * 1000);
    return { from: start, to: end };
  }

  private trends(
    items: { createdAt: Date; completedAt: Date | null }[],
    range: { from: Date; to: Date },
  ) {
    const buckets = new Map<string, { period: string; created: number; completed: number }>();
    const ensure = (date: Date) => {
      const period = weekStart(date);
      const current = buckets.get(period) ?? { period, created: 0, completed: 0 };
      buckets.set(period, current);
      return current;
    };
    for (const item of items) {
      if (item.createdAt >= range.from && item.createdAt <= range.to) ensure(item.createdAt).created += 1;
      if (item.completedAt && item.completedAt >= range.from && item.completedAt <= range.to) ensure(item.completedAt).completed += 1;
    }
    return [...buckets.values()].sort((left, right) => left.period.localeCompare(right.period));
  }
}

function endOfKigaliDay(date: Date): Date {
  return parseKigaliDate(kigaliDateKey(date), true);
}

function weekStart(date: Date): string {
  const [year, month, day] = kigaliDateKey(date).split("-").map(Number);
  const utc = new Date(Date.UTC(year, month - 1, day));
  const weekday = utc.getUTCDay();
  utc.setUTCDate(utc.getUTCDate() + (weekday === 0 ? -6 : 1 - weekday));
  return utc.toISOString().slice(0, 10);
}

function rollup(values: ProjectHealth[]): ProjectHealth {
  if (values.length === 0) return "HEALTHY";
  if (values.includes("DELAYED")) return "DELAYED";
  if (values.includes("AT_RISK")) return "AT_RISK";
  if (values.every((value) => value === "COMPLETED")) return "COMPLETED";
  if (values.every((value) => value === "ON_HOLD")) return "ON_HOLD";
  return "HEALTHY";
}

function cell(value: string | number | null | undefined) {
  return `"${String(value ?? "").split('"').join('""')}"`;
}

function engineeringCsv(data: {
  projects: { name: string; status: string; health: string; progress: number | null; overdueCount: number; blockedCount: number }[];
}) {
  const rows = ["Project,Status,Health,Progress,Overdue,Blocked"];
  for (const project of data.projects) {
    rows.push(
      [project.name, project.status, project.health, project.progress ?? "", project.overdueCount, project.blockedCount]
        .map(cell)
        .join(","),
    );
  }
  return rows.join("\n");
}

function managementCsv(data: { departments: { department: string; activeProjects: number; health: string; overdue: number; blocked: number; completed: number }[] }) {
  const rows = ["Department,Active projects,Health,Overdue,Blocked,Completed in period"];
  for (const department of data.departments) {
    rows.push(
      [department.department, department.activeProjects, department.health, department.overdue, department.blocked, department.completed]
        .map(cell)
        .join(","),
    );
  }
  return rows.join("\n");
}
