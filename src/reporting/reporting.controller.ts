import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Query, Req } from "@nestjs/common";
import { Request } from "express";
import { RateLimit, RequirePermission } from "../platform/access/auth.decorators";
import { ExportQueryDto, HealthDto } from "./insights.dto";
import { ReportingService } from "./reporting.service";

@Controller("reporting")
export class ReportingController {
  constructor(private readonly reporting: ReportingService) {}

  @RequirePermission("reports.view")
  @Get("definitions")
  definitions() {
    return this.reporting.definitions();
  }

  @RequirePermission("tasks.view")
  @Get("personal")
  personal(@Req() request: Request) {
    return this.reporting.personal(request.currentUser!.id);
  }

  @RequirePermission("reports.export")
  @RateLimit({ bucket: "export", limit: 10, windowMs: 10 * 60_000 })
  @Get("export")
  exportReport(@Req() request: Request, @Query() query: ExportQueryDto) {
    return this.reporting.exportReport(request.currentUser!.id, query.kind === "engineering" ? "engineering" : "management", {
      departmentId: query.departmentId,
      from: query.from,
      to: query.to,
    });
  }

  @RequirePermission("projects.update")
  @Patch("projects/:id/health")
  setHealth(
    @Req() request: Request,
    @Param("id", ParseUUIDPipe) id: string,
    @Body() body: HealthDto,
  ) {
    return this.reporting.setHealth(request.currentUser!.id, id, body);
  }
}
