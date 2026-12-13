import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post, Query, Req } from "@nestjs/common";
import { Request } from "express";
import { RequirePermission } from "../access/auth.decorators";
import { AddTeamMemberDto, AuditQueryDto, CreateDepartmentDto, CreateTeamDto, TeamListQueryDto, UpdateDepartmentDto, UpdateTeamDto } from "./organization.dto";
import { OrganizationService } from "./organization.service";

@Controller()
export class OrganizationController {
  constructor(private readonly organization: OrganizationService) {}

  @RequirePermission("departments.view")
  @Get("organization")
  getOrganization() {
    return this.organization.organization();
  }

  @RequirePermission("departments.view")
  @Get("departments")
  listDepartments(@Req() request: Request) {
    return this.organization.listDepartments(request.currentUser!.id);
  }

  @RequirePermission("departments.manage")
  @Post("departments")
  createDepartment(@Req() request: Request, @Body() body: CreateDepartmentDto) {
    return this.organization.createDepartment(request.currentUser!.id, body);
  }

  @RequirePermission("departments.manage")
  @Patch("departments/:id")
  updateDepartment(
    @Req() request: Request,
    @Param("id", ParseUUIDPipe) id: string,
    @Body() body: UpdateDepartmentDto,
  ) {
    return this.organization.updateDepartment(request.currentUser!.id, id, body);
  }

  @RequirePermission("teams.view")
  @Get("teams")
  listTeams(@Req() request: Request, @Query() query: TeamListQueryDto) {
    return this.organization.listTeams(request.currentUser!.id, query.departmentId);
  }

  @RequirePermission("teams.view")
  @Get("teams/:id")
  getTeam(@Req() request: Request, @Param("id", ParseUUIDPipe) id: string) {
    return this.organization.getTeam(request.currentUser!.id, id);
  }

  @RequirePermission("teams.manage")
  @Post("teams/:id/members")
  addTeamMember(@Req() request: Request, @Param("id", ParseUUIDPipe) id: string, @Body() body: AddTeamMemberDto) {
    return this.organization.addMember(request.currentUser!.id, id, body.userId);
  }

  @RequirePermission("teams.manage")
  @Delete("teams/:id/members/:userId")
  removeTeamMember(
    @Req() request: Request,
    @Param("id", ParseUUIDPipe) id: string,
    @Param("userId", ParseUUIDPipe) userId: string,
  ) {
    return this.organization.removeMember(request.currentUser!.id, id, userId);
  }

  @RequirePermission("teams.manage")
  @Post("teams")
  createTeam(@Req() request: Request, @Body() body: CreateTeamDto) {
    return this.organization.createTeam(request.currentUser!.id, body);
  }

  @RequirePermission("departments.manage")
  @Delete("departments/:id")
  deleteDepartment(@Req() request: Request, @Param("id", ParseUUIDPipe) id: string) {
    return this.organization.deleteDepartment(request.currentUser!.id, id);
  }

  @RequirePermission("teams.manage")
  @Patch("teams/:id")
  updateTeam(@Req() request: Request, @Param("id", ParseUUIDPipe) id: string, @Body() body: UpdateTeamDto) {
    return this.organization.updateTeam(request.currentUser!.id, id, body);
  }

  @RequirePermission("teams.manage")
  @Delete("teams/:id")
  deleteTeam(@Req() request: Request, @Param("id", ParseUUIDPipe) id: string) {
    return this.organization.deleteTeam(request.currentUser!.id, id);
  }

  @RequirePermission("roles.view")
  @Get("roles")
  listRoles(@Req() request: Request) {
    return this.organization.listRoles(request.currentUser!.id);
  }

  @RequirePermission("audit.view")
  @Get("audit")
  listAudit(@Req() request: Request, @Query() query: AuditQueryDto) {
    return this.organization.listAudit(request.currentUser!.id, query);
  }
}
