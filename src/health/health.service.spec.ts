import { ServiceUnavailableException } from "@nestjs/common";
import { HealthService } from "./health.service";
import { PrismaService } from "../database/prisma.service";
import { AppConfig } from "../config/app-config.service";

describe("HealthService", () => {
  const config = {
    env: {
      NODE_ENV: "test",
      PORT: 3000,
      DATABASE_URL: "postgresql://solektra:solektra@localhost:5432/solektra_test",
      FRONTEND_ORIGIN: "http://localhost:5173",
      SESSION_SECRET: "test-session-secret-with-32-characters",
      SESSION_COOKIE_NAME: "solektra.sid",
      DEFAULT_TIMEZONE: "Africa/Kigali",
      ORGANIZATION_NAME: "Solektra Rwanda",
    },
  } as AppConfig;

  function createService(query: () => Promise<unknown>) {
    const prisma = { $queryRaw: query } as unknown as PrismaService;
    return new HealthService(prisma, config);
  }

  it("reports the service as healthy when the database responds", async () => {
    const service = createService(async () => [{ ok: 1 }]);
    const result = await service.check();

    expect(result.data.status).toBe("ok");
    expect(result.data.database).toBe("up");
    expect(result.data.timezone).toBe("Africa/Kigali");
    expect(result.data.organization).toBe("Solektra Rwanda");
  });

  it("rejects the health check when the database is unavailable", async () => {
    const service = createService(async () => {
      throw new Error("connection refused");
    });

    await expect(service.check()).rejects.toBeInstanceOf(ServiceUnavailableException);
  });
});
