import { Module } from "@nestjs/common";
import { PlatformModule } from "../platform/platform.module";
import { FILE_STORE, LocalFileStore } from "./file-store";
import { WorkspaceController } from "./workspace.controller";
import { WorkspaceService } from "./workspace.service";

@Module({
  imports: [PlatformModule],
  controllers: [WorkspaceController],
  providers: [
    WorkspaceService,
    { provide: FILE_STORE, useClass: LocalFileStore },
  ],
})
export class WorkspaceModule {}