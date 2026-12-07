import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Query, Req } from "@nestjs/common";
import { ContributionStatus, RequirementStatus } from "@prisma/client";
import { Request } from "express";
import { RequirePermission } from "../platform/access/auth.decorators";
import { CollaborationService } from "./collaboration.service";

@Controller("collaboration")
export class CollaborationController {
  constructor(private readonly collaboration: CollaborationService) {}

  @RequirePermission("meetings.view")
  @Get("meeting-types")
  async meetingTypes() {
    return { message: "Meeting types retrieved.", data: await this.collaboration.meetingTypes() };
  }

  @RequirePermission("meetings.view")
  @Get("contribution-types")
  async contributionTypes() {
    return { message: "Contribution types retrieved.", data: await this.collaboration.contributionTypes() };
  }

  @RequirePermission("meetings.view")
  @Get("meetings")
  listMeetings(@Req() request: Request) {
    return this.collaboration.listMeetings(request.currentUser!.id);
  }

  @RequirePermission("meetings.view")
  @Get("meetings/:id")
  meeting(@Req() request: Request, @Param("id", ParseUUIDPipe) id: string) {
    return this.collaboration.meeting(request.currentUser!.id, id);
  }

  @RequirePermission("meetings.create")
  @Post("meetings")
  createMeeting(@Req() request: Request, @Body() body: Record<string, unknown>) {
    return this.collaboration.createMeeting(request.currentUser!.id, body as never);
  }

  @RequirePermission("meetings.update")
  @Patch("meetings/:id")
  updateMeeting(@Req() request: Request, @Param("id", ParseUUIDPipe) id: string, @Body() body: Record<string, unknown>) {
    return this.collaboration.updateMeeting(request.currentUser!.id, id, body as never);
  }

  @RequirePermission("meetings.update")
  @Post("meetings/:id/participants")
  addParticipant(@Req() request: Request, @Param("id", ParseUUIDPipe) id: string, @Body() body: { userId: string }) {
    return this.collaboration.addParticipant(request.currentUser!.id, id, body.userId);
  }

  @RequirePermission("meetings.update")
  @Post("meetings/:id/agenda")
  addAgenda(@Req() request: Request, @Param("id", ParseUUIDPipe) id: string, @Body() body: { title: string; notes?: string }) {
    return this.collaboration.addAgenda(request.currentUser!.id, id, body.title, body.notes);
  }

  @RequirePermission("meetings.update")
  @Post("meetings/:id/decisions")
  addDecision(
    @Req() request: Request,
    @Param("id", ParseUUIDPipe) id: string,
    @Body() body: { title: string; description?: string },
  ) {
    return this.collaboration.addDecision(request.currentUser!.id, id, body.title, body.description);
  }

  @RequirePermission("meetings.view")
  @Get("contributions")
  listContributions(@Req() request: Request, @Query("meetingId") meetingId?: string) {
    return this.collaboration.listContributions(request.currentUser!.id, meetingId);
  }

  @RequirePermission("contributions.submit")
  @Post("contributions")
  createContribution(@Req() request: Request, @Body() body: Record<string, unknown>) {
    return this.collaboration.createContribution(request.currentUser!.id, body as never);
  }

  @Patch("contributions/:id")
  updateContribution(@Req() request: Request, @Param("id", ParseUUIDPipe) id: string, @Body() body: Record<string, string>) {
    return this.collaboration.updateContribution(request.currentUser!.id, id, body);
  }

  @Post("contributions/:id/review")
  review(
    @Req() request: Request,
    @Param("id", ParseUUIDPipe) id: string,
    @Body() body: { status: ContributionStatus; notes?: string; reviewerId?: string },
  ) {
    return this.collaboration.review(request.currentUser!.id, id, body);
  }

  @Post("contributions/:id/comments")
  comment(
    @Req() request: Request,
    @Param("id", ParseUUIDPipe) id: string,
    @Body() body: { body: string; mentionIds?: string[] },
  ) {
    return this.collaboration.comment(request.currentUser!.id, id, body.body, body.mentionIds ?? []);
  }

  @RequirePermission("requirements.view")
  @Get("requirements")
  listRequirements(@Req() request: Request) {
    return this.collaboration.listRequirements(request.currentUser!.id);
  }

  @Patch("requirements/:id")
  updateRequirement(
    @Req() request: Request,
    @Param("id", ParseUUIDPipe) id: string,
    @Body() body: { status: RequirementStatus },
  ) {
    return this.collaboration.updateRequirement(request.currentUser!.id, id, body.status);
  }

  @RequirePermission("requirements.convert")
  @Post("requirements/:id/convert")
  convert(@Req() request: Request, @Param("id", ParseUUIDPipe) id: string, @Body() body: Record<string, string>) {
    return this.collaboration.convert(request.currentUser!.id, id, body as never);
  }

  @RequirePermission("requirements.convert")
  @Post("requirements/:id/links")
  linkWork(
    @Req() request: Request,
    @Param("id", ParseUUIDPipe) id: string,
    @Body() body: { workItemId: string },
  ) {
    return this.collaboration.linkWork(request.currentUser!.id, id, body.workItemId);
  }

  @RequirePermission("notifications.view")
  @Get("notifications")
  notifications(@Req() request: Request) {
    return this.collaboration.listNotifications(request.currentUser!.id);
  }

  @RequirePermission("notifications.view")
  @Post("notifications/:id/read")
  markRead(@Req() request: Request, @Param("id", ParseUUIDPipe) id: string) {
    return this.collaboration.markRead(request.currentUser!.id, id);
  }

  @RequirePermission("notifications.view")
  @Get("notification-preferences")
  preferences(@Req() request: Request) {
    return this.collaboration.preferences(request.currentUser!.id);
  }

  @RequirePermission("notifications.view")
  @Patch("notification-preferences")
  updatePreferences(@Req() request: Request, @Body() body: { inApp: boolean; email: boolean }) {
    return this.collaboration.updatePreferences(request.currentUser!.id, body);
  }
}
