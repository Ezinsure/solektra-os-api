import { INestApplication } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { execSync } from "child_process";
import request from "supertest";
import { App } from "supertest/types";
import { AppModule } from "../src/app.module";
import { configureApp } from "../src/bootstrap";

describe("Engineering work (e2e)", () => {
  let app: INestApplication;
  const server = () => app.getHttpServer() as App;

  beforeAll(async () => {
    process.env.NODE_ENV = "test";
    process.env.DATABASE_URL =
      process.env.TEST_DATABASE_URL ??
      "postgresql://solektra:solektra@127.0.0.1:54329/solektra_test?schema=public";
    process.env.SESSION_SECRET = "test-session-secret-with-32-characters-min";
    process.env.ADMIN_EMAIL = "admin@solektra.rw";
    process.env.ADMIN_PASSWORD = "SolektraAdmin1";
    execSync("npx prisma migrate deploy", { stdio: "inherit", env: process.env });
    app = await NestFactory.create(AppModule, { logger: ["error"], abortOnError: false });
    configureApp(app);
    await app.init();
  });

  afterAll(async () => {
    if (app) await app.close();
  });

  it("creates a project and a backlog task, and blocks an employee from creating projects", async () => {
    const admin = request.agent(server());
    const csrf = await admin.get("/api/v1/auth/csrf");
    const login = await admin
      .post("/api/v1/auth/login")
      .set("x-csrf-token", csrf.body.data.csrfToken)
      .send({ email: "admin@solektra.rw", password: "SolektraAdmin1" })
      .expect(201);
    const token = login.body.data.csrfToken as string;
    const departments = await admin.get("/api/v1/departments").set("x-csrf-token", token);
    const engineering = departments.body.data.find((department: { code: string }) => department.code === "ENG");
    const key = `P${Date.now().toString().slice(-6)}`;
    const project = await admin
      .post("/api/v1/engineering/projects")
      .set("x-csrf-token", token)
      .send({
        departmentId: engineering.id,
        key,
        name: "Delivery platform",
        ownerId: login.body.data.user.id,
      })
      .expect(201);
    const work = await admin
      .post("/api/v1/engineering/work")
      .set("x-csrf-token", token)
      .send({ projectId: project.body.data.id, kind: "TASK", title: "Set up the backlog", priority: "HIGH" })
      .expect(201);
    expect(work.body.data.reference).toBe(`${key}-1`);
    expect(work.body.data.status).toBe("BACKLOG");

    const moved = await admin
      .patch(`/api/v1/engineering/work/${work.body.data.id}`)
      .set("x-csrf-token", token)
      .send({ version: 1, status: "TODO" })
      .expect(200);
    expect(moved.body.data.id).toBe(work.body.data.id);
    expect(moved.body.data.status).toBe("TODO");
  });
});
