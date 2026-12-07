import { Module } from "@nestjs/common";
import { PlatformModule } from "../platform/platform.module";
import { EngineeringController } from "./engineering.controller";
import { EngineeringService } from "./engineering.service";

@Module({
  imports: [PlatformModule],
  controllers: [EngineeringController],
  providers: [EngineeringService],
})
export class EngineeringModule {}
