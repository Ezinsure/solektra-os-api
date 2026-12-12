import { Injectable, NotFoundException } from "@nestjs/common";
import { PrismaService } from "../database/prisma.service";
import { AccessService } from "../platform/access/access.service";

@Injectable()
export class NotificationsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: AccessService,
  ) {}

  async list(actorId: string) {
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

  /** Creates an in-app notification and, if the person asked for it, queues an email. Safe to repeat. */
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
