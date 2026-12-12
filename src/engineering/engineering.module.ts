import { Module } from "@nestjs/common";
import { NotificationsModule } from "../notifications/notifications.module";
import { PlatformModule } from "../platform/platform.module";
import { EngineeringController } from "./engineering.controller";
import { EngineeringService } from "./engineering.service";

@Module({
  imports: [PlatformModule, NotificationsModule],
  controllers: [EngineeringController],
  providers: [EngineeringService],
  exports: [EngineeringService],
})
export class EngineeringModule {}
