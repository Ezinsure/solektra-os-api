import { Module } from "@nestjs/common";
import { NotificationsModule } from "../notifications/notifications.module";
import { PlatformModule } from "../platform/platform.module";
import { MeetingsController } from "./meetings.controller";
import { MeetingsSeed } from "./meetings.seed";
import { MeetingsService } from "./meetings.service";

@Module({
  imports: [PlatformModule, NotificationsModule],
  controllers: [MeetingsController],
  providers: [MeetingsService, MeetingsSeed],
})
export class MeetingsModule {}
