import { Module } from "@nestjs/common";
import { PlatformModule } from "../platform/platform.module";
import { ReportingController } from "./reporting.controller";
import { ReportingService } from "./reporting.service";

@Module({
  imports: [PlatformModule],
  controllers: [ReportingController],
  providers: [ReportingService],
})
export class ReportingModule {}
