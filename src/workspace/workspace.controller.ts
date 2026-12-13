import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Query, Req, UploadedFile, UseInterceptors } from "@nestjs/common";
import { FileInterceptor } from "@nestjs/platform-express";
import { Request } from "express";
import { RateLimit, RequirePermission } from "../platform/access/auth.decorators";
import { FileListQueryDto, SearchQueryDto, UploadBodyDto } from "./workspace.dto";
import { UploadedPayload, WorkspaceService } from "./workspace.service";

@Controller("workspace")
export class WorkspaceController {
  constructor(private readonly workspace: WorkspaceService) {}

  @RequirePermission("departments.view")
  @Get("modules")
  modules(@Req() request: Request) {
    return this.workspace.modules(request.currentUser!.id);
  }

  @RateLimit({ bucket: "search", limit: 60, windowMs: 60_000 })
  /** Results are filtered per type inside the service (projects, tasks, meetings, people). */
  @RequirePermission("departments.view")
  @Get("search")
  search(@Req() request: Request, @Query() query: SearchQueryDto) {
    return this.workspace.search(request.currentUser!.id, query.q ?? "");
  }

  @RequirePermission("tasks.view")
  @Get("activity")
  activity(@Req() request: Request) {
    return this.workspace.activity(request.currentUser!.id);
  }

  @RequirePermission("files.manage")
  @Get("files")
  files(@Req() request: Request, @Query() query: FileListQueryDto) {
    return this.workspace.listFiles(request.currentUser!.id, query.resourceType, query.resourceId);
  }

  @RequirePermission("files.manage")
  @RateLimit({ bucket: "upload", limit: 30, windowMs: 10 * 60_000 })
  @Post("files")
  @UseInterceptors(FileInterceptor("file", { limits: { fileSize: 10_000_000, files: 1, fields: 5 } }))
  upload(
    @Req() request: Request,
    @UploadedFile() file: UploadedPayload,
    @Body() body: UploadBodyDto,
  ) {
    return this.workspace.upload(request.currentUser!.id, file, body);
  }

  @RequirePermission("files.manage")
  @Get("files/:id")
  download(@Req() request: Request, @Param("id", ParseUUIDPipe) id: string) {
    return this.workspace.download(request.currentUser!.id, id);
  }
}
