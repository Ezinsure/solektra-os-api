import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Query, Req } from "@nestjs/common";
import { WorkKind, WorkStatus } from "@prisma/client";
import { Request } from "express";
import { RequirePermission } from "../platform/access/auth.decorators";
import { EngineeringService } from "./engineering.service";

@Controller("engineering")
export class EngineeringController {
  constructor(private readonly engineering: EngineeringService) {}

  @RequirePermission("projects.view")
  @Get("projects")
  listProjects(@Req() request: Request) {
    return this.engineering.listProjects(request.currentUser!.id);
  }

  @RequirePermission("projects.create")
  @Post("projects")
  createProject(@Req() request: Request, @Body() body: Record<string, string>) {
    return this.engineering.createProject(request.currentUser!.id, {
      departmentId: body.departmentId,
      key: body.key,
      name: body.name,
      description: body.description,
      priority: body.priority as "MEDIUM",
      ownerId: body.ownerId,
      startDate: body.startDate,
      targetDate: body.targetDate,
    });
  }

  @RequirePermission("projects.update")
  @Patch("projects/:id")
  updateProject(@Req() request: Request, @Param("id", ParseUUIDPipe) id: string, @Body() body: Record<string, string>) {
    return this.engineering.updateProject(request.currentUser!.id, id, body as never);
  }

  @RequirePermission("projects.manage_members")
  @Post("projects/:id/members")
  addMember(
    @Req() request: Request,
    @Param("id", ParseUUIDPipe) id: string,
    @Body() body: { userId: string },
  ) {
    return this.engineering.addMember(request.currentUser!.id, id, body.userId);
  }

  @RequirePermission("tasks.view")
  @Get("work")
  listWork(
    @Req() request: Request,
    @Query("projectId") projectId?: string,
    @Query("kind") kind?: WorkKind,
    @Query("status") status?: WorkStatus,
    @Query("assigneeId") assigneeId?: string,
    @Query("search") search?: string,
    @Query("backlog") backlog?: string,
    @Query("mine") mine?: string,
  ) {
    return this.engineering.listWork(request.currentUser!.id, {
      projectId,
      kind,
      status,
      assigneeId,
      search,
      backlog: backlog === "true",
      mine: mine === "true",
    });
  }

  @Post("work")
  createWork(@Req() request: Request, @Body() body: Record<string, unknown>) {
    return this.engineering.createWork(request.currentUser!.id, body as never);
  }

  @Patch("work/:id")
  updateWork(@Req() request: Request, @Param("id", ParseUUIDPipe) id: string, @Body() body: Record<string, unknown>) {
    return this.engineering.updateWork(request.currentUser!.id, id, body as never);
  }

  @Post("work/:id/dependencies")
  addDependency(
    @Req() request: Request,
    @Param("id", ParseUUIDPipe) id: string,
    @Body() body: { dependsOnId: string },
  ) {
    return this.engineering.addDependency(request.currentUser!.id, id, body.dependsOnId);
  }

  @Post("work/:id/comments")
  comment(@Req() request: Request, @Param("id", ParseUUIDPipe) id: string, @Body() body: { body: string }) {
    return this.engineering.comment(request.currentUser!.id, id, body.body);
  }
}
