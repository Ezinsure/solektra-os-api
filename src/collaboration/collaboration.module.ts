import { Module } from "@nestjs/common";
import { PlatformModule } from "../platform/platform.module";
import { CollaborationController } from "./collaboration.controller";
import { CollaborationSeed } from "./collaboration.seed";
import { CollaborationService } from "./collaboration.service";

@Module({
  imports: [PlatformModule],
  controllers: [CollaborationController],
  providers: [CollaborationService, CollaborationSeed],
  exports: [CollaborationService],
})
export class CollaborationModule {}
