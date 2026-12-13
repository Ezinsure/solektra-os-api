import { Controller, Get } from "@nestjs/common";
import { Public } from "../platform/access/auth.decorators";
import { HealthService } from "./health.service";

@Controller("health")
export class HealthController {
  constructor(private readonly healthService: HealthService) {}

  @Public()
  @Get()
  check() {
    return this.healthService.check();
  }

  /** Liveness is enough for process checks. Readiness also checks the database. */
  @Public()
  @Get("ready")
  ready() {
    return this.healthService.check();
  }
}
