import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post, Query, Req } from "@nestjs/common";
import { Request } from "express";
import { RequirePermission } from "../platform/access/auth.decorators";
import {
  AddParticipantDto,
  AgendaItemDto,
  CreateMeetingDto,
  DecisionDto,
  MeetingListQueryDto,
  PeopleQueryDto,
  UpdateAgendaItemDto,
  UpdateDecisionDto,
  UpdateMeetingDto,
} from "./meetings.dto";
import { MeetingsService } from "./meetings.service";

@Controller("meetings")
export class MeetingsController {
  constructor(private readonly meetings: MeetingsService) {}

  @RequirePermission("meetings.view")
  @Get("types")
  types() {
    return this.meetings.types();
  }

  @RequirePermission("meetings.view")
  @Get("people")
  people(@Req() request: Request, @Query() query: PeopleQueryDto) {
    return this.meetings.people(request.currentUser!.id, query.departmentId);
  }

  @RequirePermission("meetings.view")
  @Get()
  list(@Req() request: Request, @Query() query: MeetingListQueryDto) {
    return this.meetings.list(request.currentUser!.id, query);
  }

  @RequirePermission("meetings.view")
  @Get(":id")
  get(@Req() request: Request, @Param("id", ParseUUIDPipe) id: string) {
    return this.meetings.get(request.currentUser!.id, id);
  }

  @RequirePermission("meetings.create")
  @Post()
  create(@Req() request: Request, @Body() body: CreateMeetingDto) {
    return this.meetings.create(request.currentUser!.id, body);
  }

  @RequirePermission("meetings.update")
  @Patch(":id")
  update(@Req() request: Request, @Param("id", ParseUUIDPipe) id: string, @Body() body: UpdateMeetingDto) {
    return this.meetings.update(request.currentUser!.id, id, body);
  }

  @RequirePermission("meetings.update")
  @Post(":id/participants")
  addParticipant(@Req() request: Request, @Param("id", ParseUUIDPipe) id: string, @Body() body: AddParticipantDto) {
    return this.meetings.addParticipant(request.currentUser!.id, id, body);
  }

  @RequirePermission("meetings.update")
  @Delete(":id/participants/:userId")
  removeParticipant(@Req() request: Request, @Param("id", ParseUUIDPipe) id: string, @Param("userId", ParseUUIDPipe) userId: string) {
    return this.meetings.removeParticipant(request.currentUser!.id, id, userId);
  }

  @RequirePermission("meetings.update")
  @Post(":id/agenda")
  addAgenda(@Req() request: Request, @Param("id", ParseUUIDPipe) id: string, @Body() body: AgendaItemDto) {
    return this.meetings.addAgenda(request.currentUser!.id, id, body);
  }

  @RequirePermission("meetings.update")
  @Patch(":id/agenda/:itemId")
  updateAgenda(
    @Req() request: Request,
    @Param("id", ParseUUIDPipe) id: string,
    @Param("itemId", ParseUUIDPipe) itemId: string,
    @Body() body: UpdateAgendaItemDto,
  ) {
    return this.meetings.updateAgenda(request.currentUser!.id, id, itemId, body);
  }

  @RequirePermission("meetings.update")
  @Delete(":id/agenda/:itemId")
  removeAgenda(@Req() request: Request, @Param("id", ParseUUIDPipe) id: string, @Param("itemId", ParseUUIDPipe) itemId: string) {
    return this.meetings.removeAgenda(request.currentUser!.id, id, itemId);
  }

  @RequirePermission("meetings.update")
  @Post(":id/decisions")
  addDecision(@Req() request: Request, @Param("id", ParseUUIDPipe) id: string, @Body() body: DecisionDto) {
    return this.meetings.addDecision(request.currentUser!.id, id, body);
  }

  @RequirePermission("meetings.update")
  @Patch(":id/decisions/:decisionId")
  updateDecision(
    @Req() request: Request,
    @Param("id", ParseUUIDPipe) id: string,
    @Param("decisionId", ParseUUIDPipe) decisionId: string,
    @Body() body: UpdateDecisionDto,
  ) {
    return this.meetings.updateDecision(request.currentUser!.id, id, decisionId, body);
  }

  @RequirePermission("meetings.update")
  @Delete(":id/decisions/:decisionId")
  removeDecision(@Req() request: Request, @Param("id", ParseUUIDPipe) id: string, @Param("decisionId", ParseUUIDPipe) decisionId: string) {
    return this.meetings.removeDecision(request.currentUser!.id, id, decisionId);
  }
}
