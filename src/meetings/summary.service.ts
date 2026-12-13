import { ConflictException, ForbiddenException, Injectable, NotFoundException, UnprocessableEntityException } from "@nestjs/common";
import { Prisma, PointKind } from "@prisma/client";
import { PrismaService } from "../database/prisma.service";
import { EngineeringService } from "../engineering/engineering.service";
import { NotificationsService } from "../notifications/notifications.service";
import { AccessService } from "../platform/access/access.service";
import { AccessGrant, grantAllows } from "../platform/access/catalog";
import { AuditService } from "../platform/audit/audit.service";
import { CreateTicketFromPointDto } from "./summary.dto";
import { cleanContent } from "./summary-content";

const person = { select: { id: true, firstName: true, lastName: true } } as const;

const pointInclude = {
  author: person,
  work: { select: { id: true, projectId: true, number: true, title: true, status: true, assignee: person, project: { select: { key: true } } }, orderBy: { createdAt: "asc" as const } },
} satisfies Prisma.SummaryPointInclude;

type PointRecord = Prisma.SummaryPointGetPayload<{ include: typeof pointInclude }>;

/** The summary of one meeting: sections of formatted points that the whole department can write into. */
@Injectable()
export class SummaryService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: AccessService,
    private readonly audit: AuditService,
    private readonly engineering: EngineeringService,
    private readonly notifications: NotificationsService,
  ) {}

  // ---------------------------------------------------------------------------
  // Reading
  // ---------------------------------------------------------------------------

  async version(actorId: string, meetingId: string) {
    const meeting = await this.requireMeeting(actorId, meetingId);
    return { message: "Summary version retrieved.", data: { version: meeting.summaryVersion } };
  }

  /** The whole summary. `known` is the version the client already holds. */
  async read(actorId: string, meetingId: string, known?: number) {
    const { meeting, grants } = await this.requireMeetingWithGrants(actorId, meetingId);
    if (known !== undefined && known === meeting.summaryVersion) {
      return { notModified: true as const, version: meeting.summaryVersion };
    }
    const sections = await this.prisma.summarySection.findMany({
      where: { meetingId },
      orderBy: { position: "asc" },
      include: { createdBy: person, points: { orderBy: { position: "asc" }, include: pointInclude } },
    });
    const lead = this.isLead(grants, meeting.departmentId);
    const manages = (authorId: string) => authorId === actorId || meeting.organizerId === actorId || lead;
    return {
      notModified: false as const,
      version: meeting.summaryVersion,
      message: "Summary retrieved.",
      data: {
        version: meeting.summaryVersion,
        canCreateTickets: grantAllows(grants, "tasks.create", { departmentId: meeting.departmentId }),
        sections: sections.map((section) => ({
          ...section,
          canManage: manages(section.createdById),
          points: section.points.map((point) => ({ ...point, canEdit: manages(point.authorId) })),
        })),
      },
    };
  }

  async revisions(actorId: string, pointId: string) {
    const point = await this.requirePoint(pointId);
    await this.requireMeeting(actorId, point.meetingId);
    const revisions = await this.prisma.pointRevision.findMany({
      where: { pointId },
      orderBy: { version: "desc" },
      include: { editor: person },
    });
    return { message: "Revisions retrieved.", data: revisions };
  }

  // ---------------------------------------------------------------------------
  // Sections
  // ---------------------------------------------------------------------------

  async addSection(actorId: string, meetingId: string, title: string) {
    const meeting = await this.requireMeeting(actorId, meetingId);
    const section = await this.prisma.$transaction(async (tx) => {
      const last = await tx.summarySection.aggregate({ where: { meetingId }, _max: { position: true } });
      const created = await tx.summarySection.create({ data: { meetingId, title, position: (last._max.position ?? -1) + 1, createdById: actorId } });
      await this.bump(tx, meetingId);
      return created;
    });
    await this.audit.record({ actorId, action: "summary.section.create", resourceType: "meeting", resourceId: meetingId, departmentId: meeting.departmentId });
    return { message: "Section added.", data: section };
  }

  async updateSection(actorId: string, sectionId: string, input: { version: number; title?: string; position?: number }) {
    const section = await this.requireSection(sectionId);
    const { meeting, grants } = await this.requireMeetingWithGrants(actorId, section.meetingId);
    this.assertManages(actorId, meeting, grants, section.createdById);
    const updated = await this.prisma.$transaction(async (tx) => {
      const changed = await tx.summarySection.updateMany({
        where: { id: sectionId, version: input.version },
        data: { ...(input.title !== undefined ? { title: input.title } : {}), version: { increment: 1 } },
      });
      if (changed.count === 0) throw await this.sectionConflict(sectionId);
      if (input.position !== undefined) {
        const ids = (await tx.summarySection.findMany({ where: { meetingId: section.meetingId }, orderBy: { position: "asc" }, select: { id: true } })).map((item) => item.id);
        ids.splice(ids.indexOf(sectionId), 1);
        ids.splice(Math.min(input.position, ids.length), 0, sectionId);
        for (const [index, id] of ids.entries()) await tx.summarySection.update({ where: { id }, data: { position: index } });
      }
      await this.bump(tx, section.meetingId);
      return tx.summarySection.findUniqueOrThrow({ where: { id: sectionId } });
    });
    return { message: "Section updated.", data: updated };
  }

  async removeSection(actorId: string, sectionId: string) {
    const section = await this.requireSection(sectionId);
    const { meeting, grants } = await this.requireMeetingWithGrants(actorId, section.meetingId);
    const lead = this.isLead(grants, meeting.departmentId) || meeting.organizerId === actorId;
    if (!lead) {
      const others = await this.prisma.summaryPoint.count({ where: { sectionId, authorId: { not: actorId } } });
      if (section.createdById !== actorId || others > 0) {
        throw new ForbiddenException("This section has points from other people. Only the organizer or a team lead can remove it.");
      }
    }
    await this.prisma.$transaction(async (tx) => {
      await tx.summarySection.delete({ where: { id: sectionId } });
      const rest = await tx.summarySection.findMany({ where: { meetingId: section.meetingId }, orderBy: { position: "asc" }, select: { id: true } });
      for (const [index, item] of rest.entries()) await tx.summarySection.update({ where: { id: item.id }, data: { position: index } });
      await this.bump(tx, section.meetingId);
    });
    await this.audit.record({ actorId, action: "summary.section.delete", resourceType: "meeting", resourceId: section.meetingId, departmentId: meeting.departmentId, metadata: { title: section.title } });
    return { message: "Section removed.", data: { id: sectionId } };
  }

  // ---------------------------------------------------------------------------
  // Points
  // ---------------------------------------------------------------------------

  async addPoint(actorId: string, sectionId: string, input: { kind?: PointKind; content: unknown }) {
    const section = await this.requireSection(sectionId);
    await this.requireMeeting(actorId, section.meetingId);
    const { doc, plainText } = cleanContent(input.content);
    const kind = input.kind ?? "NOTE";
    const point = await this.prisma.$transaction(async (tx) => {
      const last = await tx.summaryPoint.aggregate({ where: { sectionId }, _max: { position: true } });
      const created = await tx.summaryPoint.create({
        data: { sectionId, meetingId: section.meetingId, kind, content: doc as unknown as Prisma.InputJsonValue, plainText, position: (last._max.position ?? -1) + 1, authorId: actorId },
        include: pointInclude,
      });
      await tx.pointRevision.create({ data: { pointId: created.id, version: 1, kind, content: doc as unknown as Prisma.InputJsonValue, plainText, editorId: actorId } });
      await this.bump(tx, section.meetingId);
      return created;
    });
    return { message: "Point added.", data: { ...point, canEdit: true } };
  }

  async updatePoint(actorId: string, pointId: string, input: { version: number; kind?: PointKind; content?: unknown; sectionId?: string; position?: number }) {
    const point = await this.requirePoint(pointId);
    const { meeting, grants } = await this.requireMeetingWithGrants(actorId, point.meetingId);
    this.assertManages(actorId, meeting, grants, point.authorId);
    const cleaned = input.content !== undefined ? cleanContent(input.content) : null;
    const targetSectionId = input.sectionId ?? point.sectionId;
    if (targetSectionId !== point.sectionId) {
      const target = await this.prisma.summarySection.findUnique({ where: { id: targetSectionId } });
      if (!target || target.meetingId !== point.meetingId) {
        throw new UnprocessableEntityException({ message: "Validation failed.", errors: { sectionId: ["Choose a section of this meeting."] } });
      }
    }
    const edits = cleaned !== null || input.kind !== undefined;
    const updated = await this.prisma.$transaction(async (tx) => {
      const changed = await tx.summaryPoint.updateMany({
        where: { id: pointId, version: input.version },
        data: {
          ...(cleaned ? { content: cleaned.doc as unknown as Prisma.InputJsonValue, plainText: cleaned.plainText } : {}),
          ...(input.kind !== undefined ? { kind: input.kind } : {}),
          ...(targetSectionId !== point.sectionId ? { sectionId: targetSectionId } : {}),
          ...(edits ? { version: { increment: 1 } } : {}),
        },
      });
      if (changed.count === 0) throw await this.pointConflict(pointId, actorId, meeting, grants);
      if (input.position !== undefined || targetSectionId !== point.sectionId) {
        const ids = (await tx.summaryPoint.findMany({ where: { sectionId: targetSectionId }, orderBy: { position: "asc" }, select: { id: true } })).map((item) => item.id);
        const current = ids.indexOf(pointId);
        if (current >= 0) ids.splice(current, 1);
        ids.splice(Math.min(input.position ?? ids.length, ids.length), 0, pointId);
        for (const [index, id] of ids.entries()) await tx.summaryPoint.update({ where: { id }, data: { position: index } });
        if (targetSectionId !== point.sectionId) {
          const rest = await tx.summaryPoint.findMany({ where: { sectionId: point.sectionId }, orderBy: { position: "asc" }, select: { id: true } });
          for (const [index, item] of rest.entries()) await tx.summaryPoint.update({ where: { id: item.id }, data: { position: index } });
        }
      }
      const fresh = await tx.summaryPoint.findUniqueOrThrow({ where: { id: pointId }, include: pointInclude });
      if (edits) {
        await tx.pointRevision.create({ data: { pointId, version: fresh.version, kind: fresh.kind, content: fresh.content as Prisma.InputJsonValue, plainText: fresh.plainText, editorId: actorId } });
      }
      await this.bump(tx, point.meetingId);
      return fresh;
    });
    return { message: "Point saved.", data: { ...updated, canEdit: true } };
  }

  async removePoint(actorId: string, pointId: string) {
    const point = await this.requirePoint(pointId);
    const { meeting, grants } = await this.requireMeetingWithGrants(actorId, point.meetingId);
    this.assertManages(actorId, meeting, grants, point.authorId);
    await this.prisma.$transaction(async (tx) => {
      await tx.summaryPoint.delete({ where: { id: pointId } });
      const rest = await tx.summaryPoint.findMany({ where: { sectionId: point.sectionId }, orderBy: { position: "asc" }, select: { id: true } });
      for (const [index, item] of rest.entries()) await tx.summaryPoint.update({ where: { id: item.id }, data: { position: index } });
      await this.bump(tx, point.meetingId);
    });
    await this.audit.record({ actorId, action: "summary.point.delete", resourceType: "meeting", resourceId: point.meetingId, departmentId: meeting.departmentId, metadata: { pointId } });
    return { message: "Point removed.", data: { id: pointId } };
  }

  /** A team lead turns a point into a ticket. The ticket remembers the meeting, section, and point. */
  async createTicket(actorId: string, pointId: string, input: CreateTicketFromPointDto) {
    const point = await this.requirePoint(pointId);
    const { meeting } = await this.requireMeetingWithGrants(actorId, point.meetingId);
    const section = await this.requireSection(point.sectionId);
    const title = input.title ?? firstLine(point.plainText);
    const created = await this.engineering.createWork(
      actorId,
      {
        projectId: input.projectId,
        kind: "TASK",
        title,
        description: point.plainText,
        priority: input.priority,
        assigneeId: input.assigneeId,
        dueDate: input.dueDate,
      } as never,
      { meetingId: meeting.id, sectionId: section.id, pointId, label: `From the meeting "${meeting.title}", section "${section.title}"`, meetingTitle: meeting.title },
    );
    await this.prisma.$transaction((tx) => this.bump(tx, meeting.id));
    // The author hears that their point became a task. An assignee already hears about the assignment.
    if (point.authorId !== actorId && point.authorId !== input.assigneeId) {
      void this.notifications.notify(point.authorId, {
        title: "A task was created from your point",
        body: `${title} (from the meeting "${meeting.title}")`,
        resourceType: "work",
        resourceId: created.data.id,
        link: `/engineering/${input.projectId}/work/${created.data.id}`,
      });
    }
    await this.audit.record({ actorId, action: "summary.point.ticket", resourceType: "meeting", resourceId: meeting.id, departmentId: meeting.departmentId, metadata: { pointId, workItemId: created.data.id } });
    return created;
  }

  // ---------------------------------------------------------------------------
  // Helpers
  // ---------------------------------------------------------------------------

  private bump(tx: Prisma.TransactionClient, meetingId: string) {
    return tx.meeting.update({ where: { id: meetingId }, data: { summaryVersion: { increment: 1 } }, select: { summaryVersion: true } });
  }

  private isLead(grants: AccessGrant[], departmentId: string) {
    return grantAllows(grants, "tasks.create", { departmentId }) && grantAllows(grants, "tasks.assign", { departmentId });
  }

  /** Authors edit their own work. The organizer and a team lead of the department edit anyone's. */
  private assertManages(actorId: string, meeting: { organizerId: string; departmentId: string }, grants: AccessGrant[], authorId: string) {
    if (authorId === actorId || meeting.organizerId === actorId || this.isLead(grants, meeting.departmentId)) return;
    throw new ForbiddenException("Only the author, the organizer, or a team lead can change this.");
  }

  private async requireMeetingWithGrants(actorId: string, meetingId: string) {
    const meeting = await this.prisma.meeting.findUnique({
      where: { id: meetingId },
      select: { id: true, title: true, departmentId: true, organizerId: true, summaryVersion: true },
    });
    const grants = await this.access.grantsFor(actorId);
    if (!meeting || !grantAllows(grants, "meetings.view", { departmentId: meeting.departmentId })) {
      throw new NotFoundException("Meeting not found.");
    }
    return { meeting, grants };
  }

  private async requireMeeting(actorId: string, meetingId: string) {
    return (await this.requireMeetingWithGrants(actorId, meetingId)).meeting;
  }

  private async requireSection(id: string) {
    const section = await this.prisma.summarySection.findUnique({ where: { id } });
    if (!section) throw new NotFoundException("Section not found.");
    return section;
  }

  private async requirePoint(id: string) {
    const point = await this.prisma.summaryPoint.findUnique({ where: { id } });
    if (!point) throw new NotFoundException("Point not found.");
    return point;
  }

  private async sectionConflict(sectionId: string) {
    const current = await this.prisma.summarySection.findUnique({ where: { id: sectionId } });
    return new ConflictException({ message: CONFLICT_MESSAGE, code: "VERSION_CONFLICT", data: current });
  }

  private async pointConflict(pointId: string, actorId: string, meeting: { organizerId: string; departmentId: string }, grants: AccessGrant[]) {
    const current = await this.prisma.summaryPoint.findUnique({ where: { id: pointId }, include: pointInclude });
    const lead = this.isLead(grants, meeting.departmentId);
    const canEdit = !current || current.authorId === actorId || meeting.organizerId === actorId || lead;
    return new ConflictException({ message: CONFLICT_MESSAGE, code: "VERSION_CONFLICT", data: current ? { ...current, canEdit } : null });
  }
}

const CONFLICT_MESSAGE = "Someone else changed this while you were editing. Review the latest version and try again.";

function firstLine(text: string): string {
  const line = text.split("\n").find((item) => item.trim().length > 0)?.trim() ?? "Task from meeting";
  return line.length > 120 ? `${line.slice(0, 117)}...` : line;
}

export type { PointRecord };
