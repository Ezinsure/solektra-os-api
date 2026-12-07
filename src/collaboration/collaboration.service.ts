import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from "@nestjs/common";
import { ContributionStatus, Prisma, RequirementStatus, WorkStatus } from "@prisma/client";
import { PrismaService } from "../database/prisma.service";
import { AccessService } from "../platform/access/access.service";
import { AuditService } from "../platform/audit/audit.service";

const COMPLETE = new Set<WorkStatus>(["DONE", "RESOLVED", "CLOSED"]);
const NOT_STARTED = new Set<WorkStatus>(["BACKLOG", "TODO", "REPORTED"]);

const person = { select: { id: true, firstName: true, lastName: true, email: true } };

@Injectable()
export class CollaborationService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: AccessService,
    private readonly audit: AuditService,
  ) {}

  meetingTypes() {
    return this.prisma.meetingType.findMany({ orderBy: { name: "asc" } });
  }

  contributionTypes() {
    return this.prisma.contributionType.findMany({ orderBy: { name: "asc" } });
  }

  async listMeetings(actorId: string) {
    const scope = await this.access.departmentScope(actorId, "meetings.view");
    const meetings = await this.prisma.meeting.findMany({
      where: scope === "all" ? {} : { departmentId: { in: scope } },
      orderBy: { startsAt: "desc" },
      include: meetingInclude,
    });
    return { message: "Meetings retrieved.", data: meetings };
  }

  async meeting(actorId: string, id: string) {
    const meeting = await this.requireMeeting(id);
    await this.access.assert(actorId, "meetings.view", { departmentId: meeting.departmentId });
    return { message: "Meeting retrieved.", data: meeting };
  }

  async createMeeting(actorId: string, input: {
    departmentId: string;
    typeId: string;
    title: string;
    description?: string;
    location?: string;
    startsAt: string;
    endsAt?: string;
    projectId?: string;
    teamId?: string;
    participantIds?: string[];
  }) {
    await this.access.assert(actorId, "meetings.create", { departmentId: input.departmentId });
    const participants = new Set([actorId, ...(input.participantIds ?? [])]);
    const meeting = await this.prisma.meeting.create({
      data: {
        departmentId: input.departmentId,
        typeId: input.typeId,
        title: input.title.trim(),
        description: input.description?.trim() || null,
        location: input.location?.trim() || null,
        startsAt: new Date(input.startsAt),
        endsAt: input.endsAt ? new Date(input.endsAt) : null,
        projectId: input.projectId || null,
        teamId: input.teamId || null,
        organizerId: actorId,
        participants: { create: [...participants].map((userId) => ({ userId })) },
      },
      include: meetingInclude,
    });
    await this.audit.record({
      actorId,
      action: "meetings.create",
      resourceType: "meeting",
      resourceId: meeting.id,
      departmentId: meeting.departmentId,
    });
    return { message: "Meeting created.", data: meeting };
  }

  async updateMeeting(actorId: string, id: string, input: {
    title?: string;
    description?: string;
    notes?: string;
    location?: string;
    startsAt?: string;
    endsAt?: string | null;
    status?: "SCHEDULED" | "IN_PROGRESS" | "COMPLETED" | "CANCELLED";
    projectId?: string | null;
    typeId?: string;
  }) {
    const current = await this.prisma.meeting.findUnique({ where: { id } });
    if (!current) throw new NotFoundException("Meeting not found.");
    await this.access.assert(actorId, "meetings.update", { departmentId: current.departmentId });
    const meeting = await this.prisma.meeting.update({
      where: { id },
      data: {
        title: input.title?.trim(),
        description: input.description?.trim(),
        notes: input.notes,
        location: input.location?.trim(),
        startsAt: input.startsAt ? new Date(input.startsAt) : undefined,
        endsAt: input.endsAt === undefined ? undefined : input.endsAt ? new Date(input.endsAt) : null,
        status: input.status,
        projectId: input.projectId,
        typeId: input.typeId,
      },
      include: meetingInclude,
    });
    await this.audit.record({
      actorId,
      action: "meetings.update",
      resourceType: "meeting",
      resourceId: id,
      departmentId: current.departmentId,
      metadata: { status: input.status },
    });
    return { message: "Meeting updated.", data: meeting };
  }

  async addParticipant(actorId: string, meetingId: string, userId: string) {
    const meeting = await this.prisma.meeting.findUnique({ where: { id: meetingId } });
    if (!meeting) throw new NotFoundException("Meeting not found.");
    await this.access.assert(actorId, "meetings.update", { departmentId: meeting.departmentId });
    await this.prisma.meetingParticipant.upsert({
      where: { meetingId_userId: { meetingId, userId } },
      update: {},
      create: { meetingId, userId },
    });
    await this.notify(userId, "You were added to a meeting", meeting.title, "meeting", meetingId);
    return { message: "Participant added.", data: { meetingId, userId } };
  }

  async addAgenda(actorId: string, meetingId: string, title: string, notes?: string) {
    const meeting = await this.prisma.meeting.findUnique({ where: { id: meetingId }, include: { agendaItems: true } });
    if (!meeting) throw new NotFoundException("Meeting not found.");
    await this.access.assert(actorId, "meetings.update", { departmentId: meeting.departmentId });
    const item = await this.prisma.agendaItem.create({
      data: { meetingId, title: title.trim(), notes: notes?.trim() || null, position: meeting.agendaItems.length + 1 },
    });
    return { message: "Agenda item added.", data: item };
  }

  async addDecision(actorId: string, meetingId: string, title: string, description?: string) {
    const meeting = await this.prisma.meeting.findUnique({ where: { id: meetingId } });
    if (!meeting) throw new NotFoundException("Meeting not found.");
    await this.access.assert(actorId, "meetings.update", { departmentId: meeting.departmentId });
    const decision = await this.prisma.decision.create({
      data: { meetingId, title: title.trim(), description: description?.trim() || null, recordedById: actorId },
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

  async listContributions(actorId: string, meetingId?: string) {
    const scope = await this.access.departmentScope(actorId, "meetings.view");
    const contributions = await this.prisma.contribution.findMany({
      where: {
        ...(scope === "all" ? {} : { departmentId: { in: scope } }),
        ...(meetingId ? { meetingId } : {}),
      },
      orderBy: { createdAt: "desc" },
      include: contributionInclude,
    });
    return { message: "Contributions retrieved.", data: contributions };
  }

  async createContribution(actorId: string, input: {
    departmentId: string;
    typeId: string;
    title: string;
    description: string;
    meetingId?: string;
    projectId?: string;
  }) {
    await this.access.assert(actorId, "contributions.submit", { departmentId: input.departmentId });
    if (input.meetingId) {
      const meeting = await this.prisma.meeting.findUnique({ where: { id: input.meetingId } });
      if (!meeting || meeting.departmentId !== input.departmentId) {
        throw new UnprocessableEntityException("The meeting does not belong to this department.");
      }
    }
    const contribution = await this.prisma.contribution.create({
      data: {
        departmentId: input.departmentId,
        typeId: input.typeId,
        title: input.title.trim(),
        description: input.description.trim(),
        meetingId: input.meetingId || null,
        projectId: input.projectId || null,
        authorId: actorId,
      },
      include: contributionInclude,
    });
    await this.audit.record({
      actorId,
      action: "contributions.submit",
      resourceType: "contribution",
      resourceId: contribution.id,
      departmentId: contribution.departmentId,
      metadata: { meetingId: contribution.meetingId },
    });
    return { message: "Contribution submitted.", data: contribution };
  }

  async updateContribution(actorId: string, id: string, input: { title?: string; description?: string }) {
    const current = await this.prisma.contribution.findUnique({ where: { id } });
    if (!current) throw new NotFoundException("Contribution not found.");
    const editable = current.status === "SUBMITTED" || current.status === "CHANGES_REQUESTED";
    if (!editable || current.authorId !== actorId) {
      throw new ForbiddenException("Only the author can revise a contribution that is awaiting review.");
    }
    const contribution = await this.prisma.contribution.update({
      where: { id },
      data: { title: input.title?.trim(), description: input.description?.trim() },
      include: contributionInclude,
    });
    return { message: "Contribution updated.", data: contribution };
  }

  async review(actorId: string, id: string, input: { status: ContributionStatus; notes?: string; reviewerId?: string }) {
    const current = await this.prisma.contribution.findUnique({ where: { id }, include: { type: true, author: person } });
    if (!current) throw new NotFoundException("Contribution not found.");
    const next = input.status;
    if (next === "UNDER_REVIEW" || next === "CHANGES_REQUESTED") {
      await this.access.assert(actorId, "meetings.review", { departmentId: current.departmentId });
    } else if (next === "APPROVED" || next === "REJECTED") {
      await this.access.assert(actorId, "meetings.approve", { departmentId: current.departmentId });
    } else if (next === "SUBMITTED" && current.status === "CHANGES_REQUESTED" && current.authorId === actorId) {
      await this.access.assert(actorId, "contributions.submit", { departmentId: current.departmentId });
    } else {
      throw new UnprocessableEntityException("That review transition is not allowed.");
    }
    if (current.status === "APPROVED" || current.status === "REJECTED") {
      throw new UnprocessableEntityException("This contribution is already closed.");
    }
    if (next === "REJECTED" && !input.notes?.trim()) {
      throw new UnprocessableEntityException("A rejection needs a reason.");
    }

    const contribution = await this.prisma.$transaction(async (tx) => {
      const updated = await tx.contribution.update({
        where: { id },
        data: {
          status: next,
          reviewNotes: input.notes?.trim() || current.reviewNotes,
          reviewerId: input.reviewerId || (next === "UNDER_REVIEW" ? actorId : current.reviewerId),
          approvedAt: next === "APPROVED" ? new Date() : current.approvedAt,
        },
        include: contributionInclude,
      });
      await tx.reviewEvent.create({
        data: {
          contributionId: id,
          actorId,
          fromStatus: current.status,
          toStatus: next,
          notes: input.notes?.trim() || null,
        },
      });
      if (next === "APPROVED") {
        await tx.requirement.create({
          data: {
            contributionId: id,
            departmentId: current.departmentId,
            projectId: current.projectId,
            authorId: current.authorId,
            reviewerId: actorId,
            title: updated.title,
            description: updated.description,
            actionable: current.type.actionable,
            status: "APPROVED",
          },
        });
      }
      return updated;
    });

    await this.audit.record({
      actorId,
      action: `contributions.${next.toLowerCase()}`,
      resourceType: "contribution",
      resourceId: id,
      departmentId: current.departmentId,
    });
    if (current.authorId !== actorId) {
      await this.notify(current.authorId, `Contribution ${next.split("_").join(" ").toLowerCase()}`, contribution.title, "contribution", id);
    }
    if (input.reviewerId && input.reviewerId !== actorId) {
      await this.notify(input.reviewerId, "You were assigned a contribution to review", contribution.title, "contribution", id);
    }
    return { message: "Review recorded.", data: contribution };
  }

  async comment(actorId: string, id: string, body: string, mentionIds: string[] = []) {
    const contribution = await this.prisma.contribution.findUnique({ where: { id } });
    if (!contribution) throw new NotFoundException("Contribution not found.");
    await this.access.assert(actorId, "comments.create", { departmentId: contribution.departmentId });
    const comment = await this.prisma.contributionComment.create({
      data: { contributionId: id, authorId: actorId, body: body.trim() },
      include: { author: person },
    });
    for (const userId of new Set(mentionIds)) {
      if (userId !== actorId) {
        await this.notify(userId, "You were mentioned", contribution.title, "contribution", id);
      }
    }
    return { message: "Comment added.", data: comment };
  }

  async listRequirements(actorId: string) {
    const scope = await this.access.departmentScope(actorId, "requirements.view");
    const requirements = await this.prisma.requirement.findMany({
      where: scope === "all" ? {} : { departmentId: { in: scope } },
      orderBy: { createdAt: "desc" },
      include: requirementInclude,
    });
    return { message: "Requirements retrieved.", data: requirements };
  }

  async updateRequirement(actorId: string, id: string, status: RequirementStatus) {
    const requirement = await this.prisma.requirement.findUnique({ where: { id } });
    if (!requirement) throw new NotFoundException("Requirement not found.");
    await this.access.assert(actorId, "meetings.approve", { departmentId: requirement.departmentId });
    if (status !== "DEFERRED" && status !== "CANCELLED" && status !== "APPROVED") {
      throw new UnprocessableEntityException("Only defer, cancel, or reopen can be set directly.");
    }
    const updated = await this.prisma.requirement.update({ where: { id }, data: { status }, include: requirementInclude });
    await this.audit.record({
      actorId,
      action: "requirements.update",
      resourceType: "requirement",
      resourceId: id,
      departmentId: requirement.departmentId,
      metadata: { status },
    });
    return { message: "Requirement updated.", data: updated };
  }

  async convert(actorId: string, id: string, input: {
    projectId: string;
    title?: string;
    description?: string;
    priority?: "CRITICAL" | "HIGH" | "MEDIUM" | "LOW";
    assigneeId?: string;
    dueDate?: string;
  }) {
    const requirement = await this.prisma.requirement.findUnique({
      where: { id },
      include: { contribution: true, conversion: true, project: true },
    });
    if (!requirement) throw new NotFoundException("Requirement not found.");
    await this.access.assert(actorId, "requirements.convert", { departmentId: requirement.departmentId });
    if (!requirement.actionable) {
      throw new UnprocessableEntityException("This approved record is informational and cannot become a task.");
    }
    if (requirement.status === "CANCELLED" || requirement.status === "DEFERRED") {
      throw new UnprocessableEntityException("Deferred or cancelled requirements cannot be converted.");
    }
    if (requirement.conversion) {
      throw new ConflictException("This requirement has already been converted into a task.");
    }
    const project = await this.prisma.project.findUnique({ where: { id: input.projectId } });
    if (!project || project.departmentId !== requirement.departmentId) {
      throw new UnprocessableEntityException("Choose a project in the same department.");
    }
    await this.access.assert(actorId, "tasks.create", { departmentId: project.departmentId });

    try {
      const work = await this.prisma.$transaction(async (tx) => {
        const existing = await tx.requirementConversion.findUnique({ where: { requirementId: id } });
        if (existing) {
          throw new ConflictException("This requirement has already been converted into a task.");
        }
        const current = await tx.project.update({
          where: { id: project.id },
          data: { nextNumber: { increment: 1 } },
        });
        const item = await tx.workItem.create({
          data: {
            projectId: project.id,
            number: current.nextNumber - 1,
            kind: "TASK",
            title: (input.title || requirement.title).trim(),
            description: (input.description || requirement.description).trim(),
            status: "TODO",
            priority: input.priority ?? "MEDIUM",
            assigneeId: input.assigneeId,
            reporterId: requirement.authorId,
            dueDate: input.dueDate ? new Date(input.dueDate) : null,
          },
          include: { project: { select: { key: true } } },
        });
        await tx.requirementConversion.create({
          data: { requirementId: id, workItemId: item.id, convertedById: actorId },
        });
        await tx.requirementWork.create({ data: { requirementId: id, workItemId: item.id } });
        await tx.requirement.update({
          where: { id },
          data: { status: "IN_PROGRESS", projectId: project.id },
        });
        await tx.activity.create({
          data: {
            workItemId: item.id,
            projectId: project.id,
            actorId,
            message: `Converted from requirement ${requirement.id}.`,
          },
        });
        return item;
      });
      await this.audit.record({
        actorId,
        action: "requirements.convert",
        resourceType: "requirement",
        resourceId: id,
        departmentId: requirement.departmentId,
        metadata: { workItemId: work.id, contributionId: requirement.contributionId, meetingId: requirement.contribution.meetingId },
      });
      return {
        message: "Requirement converted into a task.",
        data: { ...work, reference: `${work.project.key}-${work.number}` },
      };
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        throw new ConflictException("This requirement has already been converted into a task.");
      }
      throw error;
    }
  }

  async linkWork(actorId: string, requirementId: string, workItemId: string) {
    const requirement = await this.prisma.requirement.findUnique({ where: { id: requirementId } });
    const work = await this.prisma.workItem.findUnique({ where: { id: workItemId }, include: { project: true } });
    if (!requirement || !work || work.project.departmentId !== requirement.departmentId) {
      throw new NotFoundException("The requirement and task must belong to the same department.");
    }
    await this.access.assert(actorId, "requirements.convert", { departmentId: requirement.departmentId });
    await this.prisma.requirementWork.upsert({
      where: { requirementId_workItemId: { requirementId, workItemId } },
      update: {},
      create: { requirementId, workItemId },
    });
    await this.syncLinkedRequirements(workItemId);
    return { message: "Task linked to the requirement.", data: { requirementId, workItemId } };
  }

  async syncLinkedRequirements(workItemId: string) {
    const links = await this.prisma.requirementWork.findMany({
      where: { workItemId },
      include: { requirement: { include: { links: { include: { workItem: true } } } } },
    });
    for (const link of links) {
      const requirement = link.requirement;
      if (requirement.status === "DEFERRED" || requirement.status === "CANCELLED") continue;
      const items = requirement.links.map((entry) => entry.workItem);
      if (items.length === 0) continue;
      const allComplete = items.every((item) => COMPLETE.has(item.status));
      const started = items.some((item) => !NOT_STARTED.has(item.status));
      const status: RequirementStatus = allComplete ? "COMPLETED" : started ? "IN_PROGRESS" : "APPROVED";
      if (status !== requirement.status) {
        await this.prisma.requirement.update({ where: { id: requirement.id }, data: { status } });
      }
    }
  }

  async listNotifications(actorId: string) {
    await this.access.departmentScope(actorId, "notifications.view");
    const notifications = await this.prisma.notification.findMany({
      where: { userId: actorId },
      orderBy: { createdAt: "desc" },
      take: 50,
    });
    return { message: "Notifications retrieved.", data: notifications };
  }

  async markRead(actorId: string, id: string) {
    const notification = await this.prisma.notification.findUnique({ where: { id } });
    if (!notification || notification.userId !== actorId) throw new NotFoundException("Notification not found.");
    const updated = await this.prisma.notification.update({ where: { id }, data: { readAt: new Date() } });
    return { message: "Notification marked as read.", data: updated };
  }

  async notify(userId: string, title: string, body: string, resourceType: string, resourceId: string) {
    const preference = await this.prisma.notificationPreference.findUnique({ where: { userId } });
    if (preference?.email) {
      const user = await this.prisma.user.findUnique({ where: { id: userId } });
      if (user) {
        await this.prisma.mailOutbox.create({ data: { toEmail: user.email, subject: title, body } });
      }
    }
    if (preference && !preference.inApp) return null;
    const existing = await this.prisma.notification.findFirst({
      where: { userId, title, resourceType, resourceId, readAt: null },
    });
    if (existing) return existing;
    return this.prisma.notification.create({ data: { userId, title, body, resourceType, resourceId } });
  }

  async preferences(actorId: string) {
    await this.access.departmentScope(actorId, "notifications.view");
    const preference = await this.prisma.notificationPreference.findUnique({ where: { userId: actorId } });
    return { message: "Notification preferences retrieved.", data: { inApp: preference?.inApp ?? true, email: preference?.email ?? false } };
  }

  async updatePreferences(actorId: string, input: { inApp: boolean; email: boolean }) {
    await this.access.departmentScope(actorId, "notifications.view");
    const preference = await this.prisma.notificationPreference.upsert({
      where: { userId: actorId },
      update: { inApp: input.inApp, email: input.email },
      create: { userId: actorId, inApp: input.inApp, email: input.email },
    });
    return { message: "Notification preferences saved.", data: { inApp: preference.inApp, email: preference.email } };
  }

  private async requireMeeting(id: string) {
    const meeting = await this.prisma.meeting.findUnique({ where: { id }, include: meetingInclude });
    if (!meeting) throw new NotFoundException("Meeting not found.");
    return meeting;
  }
}

const meetingInclude = {
  type: true,
  organizer: person,
  project: { select: { id: true, key: true, name: true } },
  participants: { include: { user: person } },
  agendaItems: { orderBy: { position: "asc" as const } },
  decisions: { orderBy: { createdAt: "asc" as const } },
  _count: { select: { contributions: true } },
} satisfies Prisma.MeetingInclude;

const contributionInclude = {
  type: true,
  author: person,
  reviewer: person,
  meeting: { select: { id: true, title: true } },
  project: { select: { id: true, key: true, name: true } },
  reviews: { orderBy: { createdAt: "asc" as const }, include: { actor: person } },
  requirement: { select: { id: true, status: true, actionable: true } },
} satisfies Prisma.ContributionInclude;

const requirementInclude = {
  contribution: { select: { id: true, meetingId: true, authorId: true } },
  conversion: { include: { convertedBy: person } },
  links: { include: { workItem: { include: { project: { select: { key: true } } } } } },
} satisfies Prisma.RequirementInclude;
