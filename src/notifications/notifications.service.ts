import { Injectable, Logger, NotFoundException, OnModuleInit } from "@nestjs/common";
import { AccountStatus } from "@prisma/client";
import { AppConfig } from "../config/app-config.service";
import { PrismaService } from "../database/prisma.service";
import { JobsService } from "../jobs/jobs.service";
import { MailService } from "../mail/mail.service";
import { AccessService } from "../platform/access/access.service";

export const NOTIFY_JOB = "notification.create";

export interface NotifyInput {
  title: string;
  body: string;
  resourceType: string;
  resourceId: string;
  /** Where the notification opens, as a path inside the web application. */
  link?: string;
}

interface NotifyPayload extends NotifyInput {
  userId: string;
}

const LIST_LIMIT = 50;

@Injectable()
export class NotificationsService implements OnModuleInit {
  private readonly logger = new Logger(NotificationsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly access: AccessService,
    private readonly jobs: JobsService,
    private readonly mail: MailService,
    private readonly config: AppConfig,
  ) {}

  onModuleInit(): void {
    this.jobs.register<NotifyPayload>(NOTIFY_JOB, (payload) => this.create(payload));
  }

  async list(actorId: string) {
    await this.access.departmentScope(actorId, "notifications.view");
    const notifications = await this.prisma.notification.findMany({ where: { userId: actorId }, orderBy: { createdAt: "desc" }, take: LIST_LIMIT });
    return { message: "Notifications retrieved.", data: notifications };
  }

  /** One indexed count. The interface asks for it every minute, so it stays cheap. */
  async unreadCount(actorId: string) {
    await this.access.departmentScope(actorId, "notifications.view");
    const count = await this.prisma.notification.count({ where: { userId: actorId, readAt: null } });
    return { message: "Unread count retrieved.", data: { count } };
  }

  async markRead(actorId: string, id: string) {
    const notification = await this.prisma.notification.findUnique({ where: { id } });
    if (!notification || notification.userId !== actorId) throw new NotFoundException("Notification not found.");
    if (notification.readAt) return { message: "Notification marked as read.", data: notification };
    const updated = await this.prisma.notification.update({ where: { id }, data: { readAt: new Date() } });
    return { message: "Notification marked as read.", data: updated };
  }

  async markAllRead(actorId: string) {
    await this.access.departmentScope(actorId, "notifications.view");
    const result = await this.prisma.notification.updateMany({ where: { userId: actorId, readAt: null }, data: { readAt: new Date() } });
    return { message: "Notifications marked as read.", data: { updated: result.count } };
  }

  /**
   * Asks for a notification. The notification, and any email the person asked for, are made by a
   * background job, so the action that caused it is not delayed and does not fail if this does.
   */
  async notify(userId: string, input: NotifyInput): Promise<void> {
    try {
      await this.jobs.enqueue(NOTIFY_JOB, { userId, ...input });
    } catch (error) {
      this.logger.error(`Could not queue a notification: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  async notifyMany(userIds: Iterable<string>, input: NotifyInput): Promise<void> {
    await Promise.all([...new Set(userIds)].map((userId) => this.notify(userId, input)));
  }

  /** Makes the in-app notification and queues the email. Safe to run twice for the same event. */
  private async create(payload: NotifyPayload): Promise<void> {
    const user = await this.prisma.user.findUnique({
      where: { id: payload.userId },
      select: { id: true, email: true, firstName: true, status: true, notificationPreference: { select: { inApp: true, email: true } } },
    });
    if (!user || user.status !== AccountStatus.ACTIVE) return;
    const preference = user.notificationPreference;
    if (preference?.email) {
      const link = payload.link ? new URL(payload.link, this.config.env.APP_URL ?? this.config.env.FRONTEND_ORIGIN).toString() : null;
      await this.mail.queue(user.email, { name: "notification", firstName: user.firstName, title: payload.title, body: payload.body, link });
    }
    if (preference && !preference.inApp) return;
    const existing = await this.prisma.notification.findFirst({
      where: { userId: user.id, title: payload.title, resourceType: payload.resourceType, resourceId: payload.resourceId, readAt: null },
      select: { id: true },
    });
    if (existing) return;
    await this.prisma.notification.create({
      data: {
        userId: user.id,
        title: payload.title,
        body: payload.body,
        resourceType: payload.resourceType,
        resourceId: payload.resourceId,
        link: payload.link ?? null,
      },
    });
  }

  async preferences(actorId: string) {
    await this.access.departmentScope(actorId, "notifications.view");
    const preference = await this.prisma.notificationPreference.findUnique({ where: { userId: actorId } });
    return {
      message: "Notification preferences retrieved.",
      data: { inApp: preference?.inApp ?? true, email: preference?.email ?? false },
    };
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
}
