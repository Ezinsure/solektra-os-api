import { ForbiddenException, Injectable, Logger, NotFoundException, UnprocessableEntityException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { pageInfo, pageWindow } from "../common/pagination";
import { PrismaService } from "../database/prisma.service";
import { NotificationsService } from "../notifications/notifications.service";
import { AccessService } from "../platform/access/access.service";
import { grantAllows } from "../platform/access/catalog";
import { AuditService } from "../platform/audit/audit.service";
import {
  AddParticipantDto,
  AgendaItemDto,
  CreateMeetingDto,
  DecisionDto,
  MeetingListQueryDto,
  UpdateAgendaItemDto,
  UpdateDecisionDto,
  UpdateMeetingDto,
} from "./meetings.dto";

const person = { select: { id: true, firstName: true, lastName: true } };

const listInclude = {
  type: true,
  organizer: person,
  department: { select: { id: true, name: true, code: true } },
  project: { select: { id: true, key: true, name: true } },
  _count: { select: { participants: true, agendaItems: true, decisions: true } },
} satisfies Prisma.MeetingInclude;

const detailInclude = {
  type: true,
  organizer: person,
  department: { select: { id: true, name: true, code: true } },
  project: { select: { id: true, key: true, name: true } },
  team: { select: { id: true, name: true } },
  participants: { include: { user: person }, orderBy: { createdAt: "asc" as const } },
  agendaItems: { orderBy: [{ position: "asc" as const }, { id: "asc" as const }] },
  decisions: { orderBy: { createdAt: "asc" as const }, include: { recordedBy: person } },
} satisfies Prisma.MeetingInclude;

@Injectable()
export class MeetingsService {
  private readonly logger = new Logger(MeetingsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly access: AccessService,
    private readonly audit: AuditService,
    private readonly notifications: NotificationsService,
  ) {}

  async types() {
    const types = await this.prisma.meetingType.findMany({ orderBy: { name: "asc" } });
    return { message: "Meeting types retrieved.", data: types };
  }

  async list(actorId: string, query: MeetingListQueryDto) {
    const scope = await this.access.departmentScope(actorId, "meetings.view");
    const { page, limit, skip, take } = pageWindow(query);
    // A department filter can narrow the scope but never widen it.
    if (query.departmentId && scope !== "all" && !scope.includes(query.departmentId)) {
      return { message: "Meetings retrieved.", data: [], pagination: pageInfo(page, limit, 0) };
    }
    const now = new Date();
    const and: Prisma.MeetingWhereInput[] = [];
    if (query.when === "upcoming") {
      and.push({ OR: [{ endsAt: { gte: now } }, { endsAt: null, startsAt: { gte: now } }] });
    } else if (query.when === "past") {
      and.push({ OR: [{ endsAt: { lt: now } }, { endsAt: null, startsAt: { lt: now } }] });
    }
    if (query.search) {
      and.push({
        OR: [
          { title: { contains: query.search, mode: "insensitive" } },
          { location: { contains: query.search, mode: "insensitive" } },
        ],
      });
    }
    const where: Prisma.MeetingWhereInput = {
      ...(scope === "all" ? {} : { departmentId: { in: scope } }),
      ...(query.departmentId ? { departmentId: query.departmentId } : {}),
      ...(query.status ? { status: query.status } : {}),
      ...(query.typeId ? { typeId: query.typeId } : {}),
      ...(and.length > 0 ? { AND: and } : {}),
    };
    const sort = query.sort ?? "startsAt";
    const direction = query.order ?? (sort === "title" || sort === "status" ? "asc" : "desc");
    const [total, meetings] = await Promise.all([
      this.prisma.meeting.count({ where }),
      this.prisma.meeting.findMany({
        where,
        orderBy: [{ [sort]: direction }, { id: "asc" }],
        skip,
        take,
        include: listInclude,
        relationLoadStrategy: "join",
      }),
    ]);
    return { message: "Meetings retrieved.", data: meetings, pagination: pageInfo(page, limit, total) };
  }

  async get(actorId: string, id: string) {
    const meeting = await this.prisma.meeting.findUnique({ where: { id }, include: detailInclude, relationLoadStrategy: "join" });
    const grants = await this.access.grantsFor(actorId);
    if (!meeting || !grantAllows(grants, "meetings.view", { departmentId: meeting.departmentId })) {
      throw new NotFoundException("Meeting not found.");
    }
    return {
      message: "Meeting retrieved.",
      data: { ...meeting, canUpdate: grantAllows(grants, "meetings.update", { departmentId: meeting.departmentId }) },
    };
  }

  /** Active people in a department, for choosing participants. */
  async people(actorId: string, departmentId: string) {
    const grants = await this.access.grantsFor(actorId);
    if (!grantAllows(grants, "meetings.view", { departmentId })) {
      throw new NotFoundException("Department not found.");
    }
    const people = await this.prisma.user.findMany({
      where: { status: "ACTIVE", departmentMemberships: { some: { departmentId } } },
      select: { id: true, firstName: true, lastName: true },
      orderBy: [{ firstName: "asc" }, { lastName: "asc" }, { id: "asc" }],
      take: 500,
    });
    return { message: "People retrieved.", data: people };
  }

  async create(actorId: string, input: CreateMeetingDto) {
    await this.access.assert(actorId, "meetings.create", { departmentId: input.departmentId });
    const startsAt = new Date(input.startsAt);
    const endsAt = input.endsAt ? new Date(input.endsAt) : null;
    this.assertTimes(startsAt, endsAt);
    await this.assertType(input.typeId);
    await this.assertInDepartment(input.departmentId, input.projectId, input.teamId);
    const participantIds = [...new Set([actorId, ...(input.participantIds ?? [])])];
    await this.assertMembers(participantIds, input.departmentId);
    const meeting = await this.prisma.meeting.create({
      data: {
        departmentId: input.departmentId,
        typeId: input.typeId,
        title: input.title,
        description: input.description || null,
        location: input.location || null,
        startsAt,
        endsAt,
        projectId: input.projectId ?? null,
        teamId: input.teamId ?? null,
        organizerId: actorId,
        participants: { create: participantIds.map((userId) => ({ userId })) },
      },
      include: detailInclude,
    });
    await this.audit.record({
      actorId,
      action: "meetings.create",
      resourceType: "meeting",
      resourceId: meeting.id,
      departmentId: meeting.departmentId,
    });
    this.notifyAdded(participantIds.filter((userId) => userId !== actorId), meeting.id, meeting.title);
    return { message: "Meeting created.", data: { ...meeting, canUpdate: true } };
  }

  async update(actorId: string, id: string, input: UpdateMeetingDto) {
    const current = await this.requireEditable(actorId, id);
    if (input.typeId) await this.assertType(input.typeId);
    if (input.projectId) await this.assertInDepartment(current.departmentId, input.projectId, undefined);
    const startsAt = input.startsAt ? new Date(input.startsAt) : current.startsAt;
    const endsAt = input.endsAt === undefined ? current.endsAt : input.endsAt ? new Date(input.endsAt) : null;
    this.assertTimes(startsAt, endsAt);
    const meeting = await this.prisma.meeting.update({
      where: { id },
      data: {
        typeId: input.typeId,
        title: input.title,
        description: input.description === undefined ? undefined : input.description || null,
        notes: input.notes === undefined ? undefined : input.notes || null,
        location: input.location === undefined ? undefined : input.location || null,
        startsAt: input.startsAt ? startsAt : undefined,
        endsAt: input.endsAt === undefined ? undefined : endsAt,
        status: input.status,
        projectId: input.projectId,
      },
      include: detailInclude,
    });
    await this.audit.record({
      actorId,
      action: "meetings.update",
      resourceType: "meeting",
      resourceId: id,
      departmentId: current.departmentId,
      metadata: { fields: Object.keys(input), status: input.status },
    });
    return { message: "Meeting updated.", data: { ...meeting, canUpdate: true } };
  }

  async addParticipant(actorId: string, meetingId: string, input: AddParticipantDto) {
    const meeting = await this.requireEditable(actorId, meetingId);
    await this.assertMembers([input.userId], meeting.departmentId);
    const existing = await this.prisma.meetingParticipant.findUnique({ where: { meetingId_userId: { meetingId, userId: input.userId } } });
    if (!existing) {
      await this.prisma.meetingParticipant.create({ data: { meetingId, userId: input.userId } });
      this.notifyAdded([input.userId].filter((userId) => userId !== actorId), meetingId, meeting.title);
    }
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: input.userId }, select: person.select });
    return { message: "Participant added.", data: { meetingId, user } };
  }

  async removeParticipant(actorId: string, meetingId: string, userId: string) {
    const meeting = await this.requireEditable(actorId, meetingId);
    if (userId === meeting.organizerId) {
      throw new UnprocessableEntityException("The organizer cannot be removed from the meeting.");
    }
    await this.prisma.meetingParticipant.deleteMany({ where: { meetingId, userId } });
    return { message: "Participant removed.", data: { meetingId, userId } };
  }

  async addAgenda(actorId: string, meetingId: string, input: AgendaItemDto) {
    await this.requireEditable(actorId, meetingId);
    const last = await this.prisma.agendaItem.aggregate({ where: { meetingId }, _max: { position: true } });
    const item = await this.prisma.agendaItem.create({
      data: { meetingId, title: input.title, notes: input.notes || null, position: (last._max.position ?? 0) + 1 },
    });
    return { message: "Agenda item added.", data: item };
  }

  async updateAgenda(actorId: string, meetingId: string, itemId: string, input: UpdateAgendaItemDto) {
    await this.requireEditable(actorId, meetingId);
    await this.requireAgendaItem(meetingId, itemId);
    const item = await this.prisma.agendaItem.update({
      where: { id: itemId },
      data: { title: input.title, notes: input.notes === undefined ? undefined : input.notes || null },
    });
    return { message: "Agenda item updated.", data: item };
  }

  async removeAgenda(actorId: string, meetingId: string, itemId: string) {
    await this.requireEditable(actorId, meetingId);
    await this.requireAgendaItem(meetingId, itemId);
    await this.prisma.agendaItem.delete({ where: { id: itemId } });
    return { message: "Agenda item removed.", data: { id: itemId } };
  }

  async addDecision(actorId: string, meetingId: string, input: DecisionDto) {
    const meeting = await this.requireEditable(actorId, meetingId);
    const decision = await this.prisma.decision.create({
      data: { meetingId, title: input.title, description: input.description || null, recordedById: actorId },
      include: { recordedBy: person },
    });
    await this.audit.record({
      actorId,
      action: "meetings.decision",
      resourceType: "meeting",
      resourceId: meetingId,
      departmentId: meeting.departmentId,
      metadata: { decisionId: decision.id },
    });
    return { message: "Decision recorded.", data: decision };
  }

  async updateDecision(actorId: string, meetingId: string, decisionId: string, input: UpdateDecisionDto) {
    await this.requireEditable(actorId, meetingId);
    await this.requireDecision(meetingId, decisionId);
    const decision = await this.prisma.decision.update({
      where: { id: decisionId },
      data: { title: input.title, description: input.description === undefined ? undefined : input.description || null },
      include: { recordedBy: person },
    });
    return { message: "Decision updated.", data: decision };
  }

  async removeDecision(actorId: string, meetingId: string, decisionId: string) {
    const meeting = await this.requireEditable(actorId, meetingId);
    await this.requireDecision(meetingId, decisionId);
    await this.prisma.decision.delete({ where: { id: decisionId } });
    await this.audit.record({
      actorId,
      action: "meetings.decision_removed",
      resourceType: "meeting",
      resourceId: meetingId,
      departmentId: meeting.departmentId,
      metadata: { decisionId },
    });
    return { message: "Decision removed.", data: { id: decisionId } };
  }

  /** The meeting, if the person may change it. Meetings outside their departments do not exist for them. */
  private async requireEditable(actorId: string, id: string) {
    const meeting = await this.prisma.meeting.findUnique({ where: { id } });
    const grants = await this.access.grantsFor(actorId);
    if (!meeting || !grantAllows(grants, "meetings.view", { departmentId: meeting.departmentId })) {
      throw new NotFoundException("Meeting not found.");
    }
    if (!grantAllows(grants, "meetings.update", { departmentId: meeting.departmentId })) {
      throw new ForbiddenException("You do not have permission to perform this action.");
    }
    return meeting;
  }

  private async requireAgendaItem(meetingId: string, itemId: string) {
    const item = await this.prisma.agendaItem.findFirst({ where: { id: itemId, meetingId } });
    if (!item) throw new NotFoundException("Agenda item not found.");
    return item;
  }

  private async requireDecision(meetingId: string, decisionId: string) {
    const decision = await this.prisma.decision.findFirst({ where: { id: decisionId, meetingId } });
    if (!decision) throw new NotFoundException("Decision not found.");
    return decision;
  }

  private assertTimes(startsAt: Date, endsAt: Date | null) {
    if (endsAt && endsAt <= startsAt) {
      throw new UnprocessableEntityException("The meeting must end after it starts.");
    }
  }

  private async assertType(typeId: string) {
    const type = await this.prisma.meetingType.findUnique({ where: { id: typeId } });
    if (!type) throw new UnprocessableEntityException("Choose a valid meeting type.");
  }

  private async assertInDepartment(departmentId: string, projectId?: string, teamId?: string) {
    if (projectId) {
      const project = await this.prisma.project.findFirst({ where: { id: projectId, departmentId } });
      if (!project) throw new UnprocessableEntityException("Choose a project in the meeting's department.");
    }
    if (teamId) {
      const team = await this.prisma.team.findFirst({ where: { id: teamId, departmentId } });
      if (!team) throw new UnprocessableEntityException("Choose a team in the meeting's department.");
    }
  }

  private async assertMembers(userIds: string[], departmentId: string) {
    const found = await this.prisma.user.count({
      where: { id: { in: userIds }, status: "ACTIVE", departmentMemberships: { some: { departmentId } } },
    });
    if (found !== userIds.length) {
      throw new UnprocessableEntityException("Participants must be active members of the meeting's department.");
    }
  }

  /** Tells people they were added. A failed notification never fails the request. */
  private notifyAdded(userIds: string[], meetingId: string, title: string) {
    if (userIds.length === 0) return;
    setImmediate(() => {
      this.notifications
        .notifyMany(userIds, { title: "You were added to a meeting", body: title, resourceType: "meeting", resourceId: meetingId, link: `/meetings/${meetingId}` })
        .catch((error: unknown) => {
          this.logger.error(`Could not notify meeting participants: ${error instanceof Error ? error.message : String(error)}`);
        });
    });
  }
}
