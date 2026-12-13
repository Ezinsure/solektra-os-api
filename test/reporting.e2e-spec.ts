import { INestApplication } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { execSync } from "child_process";
import request from "supertest";
import { App } from "supertest/types";
import { AppModule } from "../src/app.module";
import { configureApp } from "../src/bootstrap";

describe("Reporting (e2e)", () => {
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

  it("keeps a large backlog healthy and marks critical overdue work as delayed", async () => {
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
    const definitions = await admin.get("/api/v1/reporting/definitions").set("x-csrf-token", token).expect(200);
    expect(definitions.body.data.some((metric: { name: string }) => metric.name === "Project health")).toBe(true);

    const backlog = await admin
      .post("/api/v1/engineering/projects")
      .set("x-csrf-token", token)
      .send({
        departmentId: engineering.id,
        key: `B${Date.now().toString().slice(-6)}`,
        name: "Backlog only",
        ownerId: login.body.data.user.id,
      })
      .expect(201);
    await admin
      .patch(`/api/v1/engineering/projects/${backlog.body.data.id}`)
      .set("x-csrf-token", token)
      .send({ status: "ACTIVE" })
      .expect(200);
    for (let index = 0; index < 4; index += 1) {
      await admin
        .post("/api/v1/engineering/work")
        .set("x-csrf-token", token)
        .send({ projectId: backlog.body.data.id, kind: "TASK", title: `Open item ${index}` })
        .expect(201);
    }

    const delayed = await admin
      .post("/api/v1/engineering/projects")
      .set("x-csrf-token", token)
      .send({
        departmentId: engineering.id,
        key: `D${Date.now().toString().slice(-6)}`,
        name: "Overdue critical",
        ownerId: login.body.data.user.id,
      })
      .expect(201);
    await admin
      .post("/api/v1/engineering/work")
      .set("x-csrf-token", token)
      .send({
        projectId: delayed.body.data.id,
        kind: "TASK",
        title: "Missed commitment",
        priority: "HIGH",
        dueDate: "2020-01-01",
      })
      .expect(201);

    const report = await admin
      .get(`/api/v1/reporting/portfolio?departmentId=${engineering.id}`)
      .set("x-csrf-token", token)
      .expect(200);
    const healthy = report.body.data.projects.find((project: { id: string }) => project.id === backlog.body.data.id);
    const late = report.body.data.projects.find((project: { id: string }) => project.id === delayed.body.data.id);
    expect(healthy.health).toBe("HEALTHY");
    expect(healthy.factors.join(" ")).toContain("not used as a health signal");
    expect(late.health).toBe("DELAYED");
    expect(report.body.data.attention.overdueTickets.some((item: { title: string }) => item.title === "Missed commitment")).toBe(true);

    const management = await admin.get("/api/v1/reporting/management").set("x-csrf-token", token).expect(200);
    expect(management.body.data.departments.some((department: { department: string }) => department.department === "Engineering")).toBe(true);
    expect(JSON.stringify(management.body.data)).not.toContain("Missed commitment");

    const exported = await admin.get("/api/v1/reporting/export?kind=management").set("x-csrf-token", token).expect(200);
    expect(exported.body.data.csv).toContain("Engineering");
    const personal = await admin.get("/api/v1/reporting/personal").set("x-csrf-token", token).expect(200);
    expect(personal.body.data.assigned).toEqual([]);
  });
});
