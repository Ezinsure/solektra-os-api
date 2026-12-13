import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Req } from "@nestjs/common";
import { IsBoolean } from "class-validator";
import { Request } from "express";
import { RequirePermission } from "../platform/access/auth.decorators";
import { NotificationsService } from "./notifications.service";

export class NotificationPreferencesDto {
  @IsBoolean()
  inApp!: boolean;

  @IsBoolean()
  email!: boolean;
}

@Controller("notifications")
export class NotificationsController {
  constructor(private readonly notifications: NotificationsService) {}

  @RequirePermission("notifications.view")
  @Get()
  list(@Req() request: Request) {
    return this.notifications.list(request.currentUser!.id);
  }

  @RequirePermission("notifications.view")
  @Get("unread-count")
  unreadCount(@Req() request: Request) {
    return this.notifications.unreadCount(request.currentUser!.id);
  }

  @RequirePermission("notifications.view")
  @Get("preferences")
  preferences(@Req() request: Request) {
    return this.notifications.preferences(request.currentUser!.id);
  }

  @RequirePermission("notifications.view")
  @Patch("preferences")
  updatePreferences(@Req() request: Request, @Body() body: NotificationPreferencesDto) {
    return this.notifications.updatePreferences(request.currentUser!.id, body);
  }

  @RequirePermission("notifications.view")
  @Post("read-all")
  markAllRead(@Req() request: Request) {
    return this.notifications.markAllRead(request.currentUser!.id);
  }

  @RequirePermission("notifications.view")
  @Post(":id/read")
  markRead(@Req() request: Request, @Param("id", ParseUUIDPipe) id: string) {
    return this.notifications.markRead(request.currentUser!.id, id);
  }
}
