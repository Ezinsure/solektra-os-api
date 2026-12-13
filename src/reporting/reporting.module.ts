import { Module } from "@nestjs/common";
import { PlatformModule } from "../platform/platform.module";
import { InsightsController } from "./insights.controller";
import { InsightsService } from "./insights.service";
import { ReportingController } from "./reporting.controller";
import { ReportingService } from "./reporting.service";

@Module({
  imports: [PlatformModule],
  controllers: [ReportingController, InsightsController],
  providers: [ReportingService, InsightsService],
})
export class ReportingModule {}
