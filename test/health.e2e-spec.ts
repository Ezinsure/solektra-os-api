import { INestApplication } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { execSync } from "child_process";
import request from "supertest";
import { App } from "supertest/types";
import { AppModule } from "../src/app.module";
import { configureApp } from "../src/bootstrap";

describe("Platform shell (e2e)", () => {
  let app: INestApplication;

  beforeAll(async () => {
    process.env.NODE_ENV = "test";
    process.env.DATABASE_URL =
      process.env.TEST_DATABASE_URL ??
      "postgresql://solektra:solektra@localhost:54329/solektra_test?schema=public";
    process.env.SESSION_SECRET = "test-session-secret-with-32-characters-min";
    process.env.FRONTEND_ORIGIN = "http://localhost:5173";

    execSync("npx prisma migrate deploy", {
      stdio: "inherit",
      env: process.env,
    });

    app = await NestFactory.create(AppModule, { logger: ["error"], abortOnError: false });
    configureApp(app);
    await app.init();
  });

  afterAll(async () => {
    if (app) {
      await app.close();
    }
  });

  it("GET /api/v1/health reports a live database", async () => {
    const response = await request(app.getHttpServer() as App).get("/api/v1/health").expect(200);
    expect(response.body.success).toBe(true);
    expect(response.body.data.database).toBe("up");
    expect(response.body.data.timezone).toBe("Africa/Kigali");
    expect(response.body.data.organization).toBe("Solektra Rwanda");
  });

  it("issues a CSRF token and stores the session in an HttpOnly cookie", async () => {
    const response = await request(app.getHttpServer() as App).get("/api/v1/auth/csrf").expect(200);
    expect(response.body.data.csrfToken).toEqual(expect.any(String));
    const cookie = response.headers["set-cookie"];
    const serialized = Array.isArray(cookie) ? cookie.join(";") : String(cookie);
    expect(serialized.toLowerCase()).toContain("httponly");
  });

  it("rejects state-changing requests that omit the CSRF token", async () => {
    await request(app.getHttpServer() as App).post("/api/v1/health").expect(403);
  });
});
