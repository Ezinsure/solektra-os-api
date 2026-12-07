import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Query, Req } from "@nestjs/common";
import { ProjectHealth } from "@prisma/client";
import { Request } from "express";
import { RequirePermission } from "../platform/access/auth.decorators";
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

  @RequirePermission("tasks.view")
  @Get("teams/:teamId")
  team(@Req() request: Request, @Param("teamId", ParseUUIDPipe) teamId: string) {
    return this.reporting.team(request.currentUser!.id, teamId);
  }

  @RequirePermission("reports.view")
  @Get("engineering")
  engineering(
    @Req() request: Request,
    @Query("departmentId") departmentId?: string,
    @Query("from") from?: string,
    @Query("to") to?: string,
  ) {
    return this.reporting.engineering(request.currentUser!.id, { departmentId, from, to });
  }

  @RequirePermission("reports.view")
  @Get("management")
  management(@Req() request: Request, @Query("from") from?: string, @Query("to") to?: string) {
    return this.reporting.management(request.currentUser!.id, { from, to });
  }

  @RequirePermission("reports.export")
  @Get("export")
  exportReport(
    @Req() request: Request,
    @Query("kind") kind: "engineering" | "management" = "management",
    @Query("departmentId") departmentId?: string,
    @Query("from") from?: string,
    @Query("to") to?: string,
  ) {
    return this.reporting.exportReport(request.currentUser!.id, kind === "engineering" ? "engineering" : "management", {
      departmentId,
      from,
      to,
    });
  }

  @RequirePermission("projects.update")
  @Patch("projects/:id/health")
  setHealth(
    @Req() request: Request,
    @Param("id", ParseUUIDPipe) id: string,
    @Body() body: { health: ProjectHealth | null; note?: string },
  ) {
    return this.reporting.setHealth(request.currentUser!.id, id, body);
  }
}
