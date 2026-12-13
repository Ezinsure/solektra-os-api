import { Module } from "@nestjs/common";
import { NotificationsModule } from "../notifications/notifications.module";
import { PlatformModule } from "../platform/platform.module";
import { EngineeringController } from "./engineering.controller";
import { EngineeringService } from "./engineering.service";
import { PlanningController } from "./planning.controller";
import { PlanningService } from "./planning.service";
import { SavedViewsService } from "./saved-views.service";

@Module({
  imports: [PlatformModule, NotificationsModule],
  controllers: [EngineeringController, PlanningController],
  providers: [EngineeringService, PlanningService, SavedViewsService],
  exports: [EngineeringService],
})
export class EngineeringModule {}
