import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post, Query, Req } from "@nestjs/common";
import { Request } from "express";
import { PageQueryDto } from "../common/pagination";
import { RequirePermission } from "../platform/access/auth.decorators";
import {
  AddMemberDto,
  CommentDto,
  CreateProjectDto,
  CreateWorkDto,
  DependencyDto,
  ProjectListQueryDto,
  UpdateProjectDto,
  UpdateWorkDto,
  WorkListQueryDto,
} from "./engineering.dto";
import { EngineeringService } from "./engineering.service";

@Controller("engineering")
export class EngineeringController {
  constructor(private readonly engineering: EngineeringService) {}

  @RequirePermission("projects.view")
  @Get("projects")
  listProjects(@Req() request: Request, @Query() query: ProjectListQueryDto) {
    return this.engineering.listProjects(request.currentUser!.id, query);
  }

  @RequirePermission("projects.view")
  @Get("projects/options")
  projectOptions(@Req() request: Request) {
    return this.engineering.projectOptions(request.currentUser!.id);
  }

  @RequirePermission("projects.view")
  @Get("projects/:id")
  getProject(@Req() request: Request, @Param("id", ParseUUIDPipe) id: string) {
    return this.engineering.getProject(request.currentUser!.id, id);
  }

  @RequirePermission("projects.create")
  @Post("projects")
  createProject(@Req() request: Request, @Body() body: CreateProjectDto) {
    return this.engineering.createProject(request.currentUser!.id, body);
  }

  @RequirePermission("projects.update")
  @Patch("projects/:id")
  updateProject(@Req() request: Request, @Param("id", ParseUUIDPipe) id: string, @Body() body: UpdateProjectDto) {
    return this.engineering.updateProject(request.currentUser!.id, id, body);
  }

  @RequirePermission("projects.manage_members")
  @Post("projects/:id/members")
  addMember(@Req() request: Request, @Param("id", ParseUUIDPipe) id: string, @Body() body: AddMemberDto) {
    return this.engineering.addMember(request.currentUser!.id, id, body);
  }

  @RequirePermission("projects.manage_members")
  @Delete("projects/:id/members/:userId")
  removeMember(
    @Req() request: Request,
    @Param("id", ParseUUIDPipe) id: string,
    @Param("userId", ParseUUIDPipe) userId: string,
  ) {
    return this.engineering.removeMember(request.currentUser!.id, id, userId);
  }

  @RequirePermission("tasks.view")
  @Get("projects/:id/assignable")
  assignable(@Req() request: Request, @Param("id", ParseUUIDPipe) id: string) {
    return this.engineering.assignable(request.currentUser!.id, id);
  }

  @RequirePermission("tasks.view")
  @Get("work")
  listWork(@Req() request: Request, @Query() query: WorkListQueryDto) {
    return this.engineering.listWork(request.currentUser!.id, query);
  }

  @RequirePermission("tasks.view")
  @Get("work/:id")
  getWork(@Req() request: Request, @Param("id", ParseUUIDPipe) id: string) {
    return this.engineering.getWork(request.currentUser!.id, id);
  }

  @RequirePermission("tasks.view")
  @Get("work/:id/history")
  history(@Req() request: Request, @Param("id", ParseUUIDPipe) id: string, @Query() query: PageQueryDto) {
    return this.engineering.history(request.currentUser!.id, id, query);
  }

  @RequirePermission("tasks.view")
  @Get("work/:id/comments")
  comments(@Req() request: Request, @Param("id", ParseUUIDPipe) id: string, @Query() query: PageQueryDto) {
    return this.engineering.comments(request.currentUser!.id, id, query);
  }

  /** The service chooses tasks.create or bugs.create from the kind. This gate requires seeing work first. */
  @RequirePermission("tasks.view")
  @Post("work")
  createWork(@Req() request: Request, @Body() body: CreateWorkDto) {
    return this.engineering.createWork(request.currentUser!.id, body);
  }

  @RequirePermission("tasks.view")
  @Patch("work/:id")
  updateWork(@Req() request: Request, @Param("id", ParseUUIDPipe) id: string, @Body() body: UpdateWorkDto) {
    return this.engineering.updateWork(request.currentUser!.id, id, body);
  }

  @RequirePermission("tasks.view")
  @Post("work/:id/dependencies")
  addDependency(@Req() request: Request, @Param("id", ParseUUIDPipe) id: string, @Body() body: DependencyDto) {
    return this.engineering.addDependency(request.currentUser!.id, id, body.dependsOnId);
  }

  @RequirePermission("comments.create")
  @Post("work/:id/comments")
  comment(@Req() request: Request, @Param("id", ParseUUIDPipe) id: string, @Body() body: CommentDto) {
    return this.engineering.comment(request.currentUser!.id, id, body.body);
  }
}
