import { Injectable, NotFoundException, UnprocessableEntityException } from "@nestjs/common";
import { ProjectHealth, WorkStatus } from "@prisma/client";
import { PrismaService } from "../database/prisma.service";
import { AccessService } from "../platform/access/access.service";
import { AuditService } from "../platform/audit/audit.service";
import { describeActivity } from "../engineering/activity";
import { InsightsService } from "./insights.service";
import { METRIC_DEFINITIONS } from "./metrics";
import { kigaliStartOfDay } from "./time";

const COMPLETE: WorkStatus[] = ["DONE", "RESOLVED", "CLOSED"];
const person = { select: { id: true, firstName: true, lastName: true } };

@Injectable()
export class ReportingService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: AccessService,
    private readonly audit: AuditService,
    private readonly insights: InsightsService,
  ) {}

  definitions() {
    return { message: "Metric definitions retrieved.", data: METRIC_DEFINITIONS };
  }

  async personal(actorId: string) {
    const scope = await this.access.departmentScope(actorId, "tasks.view");
    const today = kigaliStartOfDay();
    const upcoming = new Date(today.getTime() + 7 * 24 * 60 * 60 * 1000);
    const department = scope === "all" ? {} : { project: { departmentId: { in: scope } } };
    const [assigned, activity] = await Promise.all([
      this.prisma.workItem.findMany({
        where: { assigneeId: actorId, status: { notIn: COMPLETE }, ...department },
        include: { project: { select: { key: true, name: true } } },
        orderBy: [{ dueDate: "asc" }, { updatedAt: "desc" }],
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
        recentActivity: activity.map((entry) => ({
          id: entry.id,
          message: describeActivity(entry),
          createdAt: entry.createdAt,
          actor: `${entry.actor.firstName} ${entry.actor.lastName}`,
        })),
      },
    };
  }

  async exportReport(actorId: string, kind: "engineering" | "management", query: { departmentId?: string; from?: string; to?: string }) {
    await this.access.departmentScope(actorId, "reports.export");
    const csv =
      kind === "engineering"
        ? engineeringCsv((await this.insights.portfolio(actorId, query)).data)
        : managementCsv((await this.insights.management(actorId, query)).data);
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
}

/** Quotes a value for CSV. A leading =, +, -, or @ would run as a formula in a spreadsheet, so it gets a leading apostrophe. */
function cell(value: string | number | null | undefined) {
  const text = String(value ?? "");
  const safe = typeof value === "string" && /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
  return `"${safe.split('"').join('""')}"`;
}

function engineeringCsv(data: {
  projects: { name: string; status: string; health: string; progress: number | null; open: number; done: number; overdue: number; blocked: number }[];
}) {
  const rows = ["Project,Status,Health,Progress,Open,Done,Overdue,Blocked"];
  for (const project of data.projects) {
    rows.push(
      [project.name, project.status, project.health, project.progress ?? "", project.open, project.done, project.overdue, project.blocked]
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
