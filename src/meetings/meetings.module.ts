import { Module } from "@nestjs/common";
import { EngineeringModule } from "../engineering/engineering.module";
import { NotificationsModule } from "../notifications/notifications.module";
import { PlatformModule } from "../platform/platform.module";
import { MeetingsController } from "./meetings.controller";
import { MeetingsSeed } from "./meetings.seed";
import { MeetingsService } from "./meetings.service";
import { SummaryController } from "./summary.controller";
import { SummaryService } from "./summary.service";

@Module({
  imports: [PlatformModule, NotificationsModule, EngineeringModule],
  controllers: [MeetingsController, SummaryController],
  providers: [MeetingsService, MeetingsSeed, SummaryService],
})
export class MeetingsModule {}
