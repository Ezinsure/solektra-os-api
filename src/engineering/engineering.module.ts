import { Module } from "@nestjs/common";
import { CollaborationModule } from "../collaboration/collaboration.module";
import { PlatformModule } from "../platform/platform.module";
import { EngineeringController } from "./engineering.controller";
import { EngineeringService } from "./engineering.service";

@Module({
  imports: [PlatformModule, CollaborationModule],
  controllers: [EngineeringController],
  providers: [EngineeringService],
})
export class EngineeringModule {}
