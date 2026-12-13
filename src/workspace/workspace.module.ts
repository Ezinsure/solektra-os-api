import path from "node:path";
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
    {
      provide: FILE_STORE,
      useFactory: () => new LocalFileStore(path.join(process.cwd(), "storage")),
    },
  ],
})
export class WorkspaceModule {}
