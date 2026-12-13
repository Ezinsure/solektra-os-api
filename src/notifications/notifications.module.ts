import { Module } from "@nestjs/common";
import { PlatformModule } from "../platform/platform.module";
import { NotificationsController } from "./notifications.controller";
import { NotificationsService } from "./notifications.service";

// Jobs and mail are global modules.
@Module({
  imports: [PlatformModule],
  controllers: [NotificationsController],
  providers: [NotificationsService],
  exports: [NotificationsService],
})
export class NotificationsModule {}
