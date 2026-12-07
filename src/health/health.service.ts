import { Injectable, ServiceUnavailableException } from "@nestjs/common";
import { AppConfig } from "../config/app-config.service";
import { PrismaService } from "../database/prisma.service";

export interface HealthData {
  status: "ok" | "degraded";
  database: "up" | "down";
  timezone: string;
  organization: string;
  time: string;
}

@Injectable()
export class HealthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: AppConfig,
  ) {}

  async check(): Promise<{ message: string; data: HealthData }> {
    const database = await this.databaseStatus();
    if (database === "down") {
      throw new ServiceUnavailableException("The database is unavailable.");
    }

    return {
      message: "Service health retrieved.",
      data: {
        status: "ok",
        database,
        timezone: this.config.env.DEFAULT_TIMEZONE,
        organization: this.config.env.ORGANIZATION_NAME,
        time: new Date().toISOString(),
      },
    };
  }

  private async databaseStatus(): Promise<"up" | "down"> {
    try {
      await this.prisma.$queryRaw`SELECT 1`;
      return "up";
    } catch {
      return "down";
    }
  }
}
