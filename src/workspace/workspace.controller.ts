import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Query, Req, UploadedFile, UseInterceptors } from "@nestjs/common";
import { FileInterceptor } from "@nestjs/platform-express";
import { Request } from "express";
import { RequirePermission } from "../platform/access/auth.decorators";
import { UploadedPayload, WorkspaceService } from "./workspace.service";

@Controller("workspace")
export class WorkspaceController {
  constructor(private readonly workspace: WorkspaceService) {}

  @RequirePermission("departments.view")
  @Get("modules")
  modules(@Req() request: Request) {
    return this.workspace.modules(request.currentUser!.id);
  }

  @Get("search")
  search(@Req() request: Request, @Query("q") query = "") {
    return this.workspace.search(request.currentUser!.id, query);
  }

  @RequirePermission("tasks.view")
  @Get("activity")
  activity(@Req() request: Request) {
    return this.workspace.activity(request.currentUser!.id);
  }

  @RequirePermission("files.manage")
  @Get("files")
  files(@Req() request: Request, @Query("resourceType") resourceType?: string, @Query("resourceId") resourceId?: string) {
    return this.workspace.listFiles(request.currentUser!.id, resourceType, resourceId);
  }

  @RequirePermission("files.manage")
  @Post("files")
  @UseInterceptors(FileInterceptor("file", { limits: { fileSize: 10_000_000 } }))
  upload(
    @Req() request: Request,
    @UploadedFile() file: UploadedPayload,
    @Body() body: { departmentId: string; resourceType?: string; resourceId?: string },
  ) {
    return this.workspace.upload(request.currentUser!.id, file, body);
  }

  @RequirePermission("files.manage")
  @Get("files/:id")
  download(@Req() request: Request, @Param("id", ParseUUIDPipe) id: string) {
    return this.workspace.download(request.currentUser!.id, id);
  }
}
