import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post, Req, Res } from "@nestjs/common";
import { Request, Response } from "express";
import { RequirePermission } from "../platform/access/auth.decorators";
import { CreatePointDto, CreateSectionDto, CreateTicketFromPointDto, UpdatePointDto, UpdateSectionDto } from "./summary.dto";
import { SummaryService } from "./summary.service";

const etag = (version: number) => `W/"${version}"`;

function knownVersion(request: Request): number | undefined {
  const match = /^(?:W\/)?"(\d+)"$/.exec(String(request.headers["if-none-match"] ?? "").trim());
  return match ? Number(match[1]) : undefined;
}

@Controller("meetings")
export class SummaryController {
  constructor(private readonly summary: SummaryService) {}

  @RequirePermission("meetings.view")
  @Get(":id/summary")
  async read(@Req() request: Request, @Res({ passthrough: true }) response: Response, @Param("id", ParseUUIDPipe) id: string) {
    const result = await this.summary.read(request.currentUser!.id, id, knownVersion(request));
    response.setHeader("ETag", etag(result.version));
    response.setHeader("Cache-Control", "private, no-cache");
    if (result.notModified) {
      response.status(304);
      return undefined;
    }
    return { message: result.message, data: result.data };
  }

  @RequirePermission("meetings.view")
  @Get(":id/summary/version")
  version(@Req() request: Request, @Param("id", ParseUUIDPipe) id: string) {
    return this.summary.version(request.currentUser!.id, id);
  }

  @RequirePermission("meetings.view")
  @Post(":id/summary/sections")
  addSection(@Req() request: Request, @Param("id", ParseUUIDPipe) id: string, @Body() body: CreateSectionDto) {
    return this.summary.addSection(request.currentUser!.id, id, body.title);
  }

  @RequirePermission("meetings.view")
  @Patch("summary/sections/:sectionId")
  updateSection(@Req() request: Request, @Param("sectionId", ParseUUIDPipe) sectionId: string, @Body() body: UpdateSectionDto) {
    return this.summary.updateSection(request.currentUser!.id, sectionId, body);
  }

  @RequirePermission("meetings.view")
  @Delete("summary/sections/:sectionId")
  removeSection(@Req() request: Request, @Param("sectionId", ParseUUIDPipe) sectionId: string) {
    return this.summary.removeSection(request.currentUser!.id, sectionId);
  }

  @RequirePermission("meetings.view")
  @Post("summary/sections/:sectionId/points")
  addPoint(@Req() request: Request, @Param("sectionId", ParseUUIDPipe) sectionId: string, @Body() body: CreatePointDto) {
    return this.summary.addPoint(request.currentUser!.id, sectionId, body);
  }

  @RequirePermission("meetings.view")
  @Patch("summary/points/:pointId")
  updatePoint(@Req() request: Request, @Param("pointId", ParseUUIDPipe) pointId: string, @Body() body: UpdatePointDto) {
    return this.summary.updatePoint(request.currentUser!.id, pointId, body);
  }

  @RequirePermission("meetings.view")
  @Delete("summary/points/:pointId")
  removePoint(@Req() request: Request, @Param("pointId", ParseUUIDPipe) pointId: string) {
    return this.summary.removePoint(request.currentUser!.id, pointId);
  }

  @RequirePermission("meetings.view")
  @Get("summary/points/:pointId/revisions")
  revisions(@Req() request: Request, @Param("pointId", ParseUUIDPipe) pointId: string) {
    return this.summary.revisions(request.currentUser!.id, pointId);
  }

  @RequirePermission("tasks.create")
  @Post("summary/points/:pointId/tickets")
  createTicket(@Req() request: Request, @Param("pointId", ParseUUIDPipe) pointId: string, @Body() body: CreateTicketFromPointDto) {
    return this.summary.createTicket(request.currentUser!.id, pointId, body);
  }
}
