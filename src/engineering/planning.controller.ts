import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post, Query, Req } from "@nestjs/common";
import { IsOptional, IsUUID } from "class-validator";
import { Request } from "express";
import { RequirePermission } from "../platform/access/auth.decorators";
import {
  BulkChangeDto,
  CompleteSprintDto,
  CreateSavedViewDto,
  CreateSprintDto,
  RankDto,
  StartSprintDto,
  UpdateSavedViewDto,
  UpdateSprintDto,
} from "./planning.dto";
import { PlanningService } from "./planning.service";
import { SavedViewsService } from "./saved-views.service";

class BoardQueryDto {
  @IsOptional()
  @IsUUID()
  sprintId?: string;
}

@Controller("engineering")
export class PlanningController {
  constructor(
    private readonly planning: PlanningService,
    private readonly views: SavedViewsService,
  ) {}

  @RequirePermission("tasks.view")
  @Get("projects/:id/board")
  board(@Req() request: Request, @Param("id", ParseUUIDPipe) id: string, @Query() query: BoardQueryDto) {
    return this.planning.board(request.currentUser!.id, id, query.sprintId);
  }

  @RequirePermission("tasks.view")
  @Get("projects/:id/planning")
  plan(@Req() request: Request, @Param("id", ParseUUIDPipe) id: string) {
    return this.planning.planning(request.currentUser!.id, id);
  }

  @RequirePermission("tasks.update")
  @Post("work/bulk")
  bulk(@Req() request: Request, @Body() body: BulkChangeDto) {
    return this.planning.bulk(request.currentUser!.id, body);
  }

  @RequirePermission("tasks.update")
  @Post("work/:id/rank")
  rank(@Req() request: Request, @Param("id", ParseUUIDPipe) id: string, @Body() body: RankDto) {
    return this.planning.rank(request.currentUser!.id, id, body);
  }

  @RequirePermission("sprints.manage")
  @Post("projects/:id/sprints")
  createSprint(@Req() request: Request, @Param("id", ParseUUIDPipe) id: string, @Body() body: CreateSprintDto) {
    return this.planning.createSprint(request.currentUser!.id, id, body);
  }

  @RequirePermission("sprints.manage")
  @Patch("sprints/:id")
  updateSprint(@Req() request: Request, @Param("id", ParseUUIDPipe) id: string, @Body() body: UpdateSprintDto) {
    return this.planning.updateSprint(request.currentUser!.id, id, body);
  }

  @RequirePermission("sprints.manage")
  @Post("sprints/:id/start")
  startSprint(@Req() request: Request, @Param("id", ParseUUIDPipe) id: string, @Body() body: StartSprintDto) {
    return this.planning.startSprint(request.currentUser!.id, id, body);
  }

  @RequirePermission("sprints.manage")
  @Post("sprints/:id/complete")
  completeSprint(@Req() request: Request, @Param("id", ParseUUIDPipe) id: string, @Body() body: CompleteSprintDto) {
    return this.planning.completeSprint(request.currentUser!.id, id, body);
  }

  @RequirePermission("sprints.manage")
  @Delete("sprints/:id")
  removeSprint(@Req() request: Request, @Param("id", ParseUUIDPipe) id: string) {
    return this.planning.removeSprint(request.currentUser!.id, id);
  }

  @RequirePermission("tasks.view")
  @Get("projects/:id/views")
  listViews(@Req() request: Request, @Param("id", ParseUUIDPipe) id: string) {
    return this.views.list(request.currentUser!.id, id);
  }

  @RequirePermission("tasks.view")
  @Post("projects/:id/views")
  createView(@Req() request: Request, @Param("id", ParseUUIDPipe) id: string, @Body() body: CreateSavedViewDto) {
    return this.views.create(request.currentUser!.id, id, body);
  }

  @RequirePermission("tasks.view")
  @Patch("views/:id")
  updateView(@Req() request: Request, @Param("id", ParseUUIDPipe) id: string, @Body() body: UpdateSavedViewDto) {
    return this.views.update(request.currentUser!.id, id, body);
  }

  @RequirePermission("tasks.view")
  @Delete("views/:id")
  removeView(@Req() request: Request, @Param("id", ParseUUIDPipe) id: string) {
    return this.views.remove(request.currentUser!.id, id);
  }
}
