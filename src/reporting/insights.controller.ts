import { Controller, Get, Param, ParseUUIDPipe, Query, Req } from "@nestjs/common";
import { Request } from "express";
import { RequirePermission } from "../platform/access/auth.decorators";
import { PeopleQueryDto, PeriodQueryDto, PortfolioQueryDto } from "./insights.dto";
import { InsightsService } from "./insights.service";

@Controller("reporting")
export class InsightsController {
  constructor(private readonly insights: InsightsService) {}

  @RequirePermission("reports.view")
  @Get("portfolio")
  portfolio(@Req() request: Request, @Query() query: PortfolioQueryDto) {
    return this.insights.portfolio(request.currentUser!.id, query);
  }

  @RequirePermission("reports.view")
  @Get("management")
  management(@Req() request: Request, @Query() query: PeriodQueryDto) {
    return this.insights.management(request.currentUser!.id, query);
  }

  @RequirePermission("tasks.view")
  @Get("projects/:id/overview")
  projectOverview(@Req() request: Request, @Param("id", ParseUUIDPipe) id: string, @Query() query: PeriodQueryDto) {
    return this.insights.projectOverview(request.currentUser!.id, id, query);
  }

  @RequirePermission("tasks.view")
  @Get("teams/:teamId")
  team(@Req() request: Request, @Param("teamId", ParseUUIDPipe) teamId: string) {
    return this.insights.team(request.currentUser!.id, teamId);
  }

  /** Who may see whom is decided in the service: administrators by department, team leads by the teams they lead. */
  @RequirePermission("tasks.view")
  @Get("people")
  people(@Req() request: Request, @Query() query: PeopleQueryDto) {
    return this.insights.people(request.currentUser!.id, query);
  }

  @RequirePermission("tasks.view")
  @Get("people/:userId")
  person(@Req() request: Request, @Param("userId", ParseUUIDPipe) userId: string, @Query() query: PeriodQueryDto) {
    return this.insights.person(request.currentUser!.id, userId, query);
  }
}
