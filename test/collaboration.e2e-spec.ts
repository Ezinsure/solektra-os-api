import { INestApplication } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { execSync } from "child_process";
import request from "supertest";
import { App } from "supertest/types";
import { AppModule } from "../src/app.module";
import { configureApp } from "../src/bootstrap";
import { eventually } from "./support/eventually";

describe("Meetings and requirements (e2e)", () => {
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

  it("reviews a contribution, converts it once, and completes the requirement only when every linked task is done", async () => {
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
    const types = await admin.get("/api/v1/collaboration/contribution-types").set("x-csrf-token", token);
    const requirementType = types.body.data.find((type: { key: string }) => type.key === "requirement");
    const decisionType = types.body.data.find((type: { key: string }) => type.key === "decision");
    const meetingTypes = await admin.get("/api/v1/collaboration/meeting-types").set("x-csrf-token", token);
    const planning = meetingTypes.body.data.find((type: { key: string }) => type.key === "planning");

    const meeting = await admin
      .post("/api/v1/collaboration/meetings")
      .set("x-csrf-token", token)
      .send({
        departmentId: engineering.id,
        typeId: planning.id,
        title: "Planning session",
        description: "Agree the next delivery slice.",
        startsAt: new Date().toISOString(),
      })
      .expect(201);

    const outside = await admin
      .post("/api/v1/collaboration/contributions")
      .set("x-csrf-token", token)
      .send({
        departmentId: engineering.id,
        typeId: requirementType.id,
        title: "Record delivery decisions",
        description: "Persist approved requirements without a meeting.",
      })
      .expect(201);
    expect(outside.body.data.meetingId).toBeNull();
    expect(outside.body.data.authorId).toBe(login.body.data.user.id);

    const submitted = await admin
      .post("/api/v1/collaboration/contributions")
      .set("x-csrf-token", token)
      .send({
        departmentId: engineering.id,
        meetingId: meeting.body.data.id,
        typeId: requirementType.id,
        title: "Publish the release checklist",
        description: "Turn the agreed checklist into tracked work.",
      })
      .expect(201);

    await admin
      .post(`/api/v1/collaboration/contributions/${submitted.body.data.id}/review`)
      .set("x-csrf-token", token)
      .send({ status: "UNDER_REVIEW", notes: "Checking scope." })
      .expect(201);
    const approved = await admin
      .post(`/api/v1/collaboration/contributions/${submitted.body.data.id}/review`)
      .set("x-csrf-token", token)
      .send({ status: "APPROVED", notes: "Accepted." })
      .expect(201);
    expect(approved.body.data.authorId).toBe(login.body.data.user.id);

    const requirements = await admin.get("/api/v1/collaboration/requirements").set("x-csrf-token", token).expect(200);
    const requirement = requirements.body.data.find(
      (item: { contribution: { id: string } }) => item.contribution.id === submitted.body.data.id,
    );
    const key = `M${Date.now().toString().slice(-6)}`;
    const project = await admin
      .post("/api/v1/engineering/projects")
      .set("x-csrf-token", token)
      .send({ departmentId: engineering.id, key, name: "Checklist", ownerId: login.body.data.user.id })
      .expect(201);
    const converted = await admin
      .post(`/api/v1/collaboration/requirements/${requirement.id}/convert`)
      .set("x-csrf-token", token)
      .send({ projectId: project.body.data.id })
      .expect(201);
    await admin
      .post(`/api/v1/collaboration/requirements/${requirement.id}/convert`)
      .set("x-csrf-token", token)
      .send({ projectId: project.body.data.id })
      .expect(409);

    const extra = await admin
      .post("/api/v1/engineering/work")
      .set("x-csrf-token", token)
      .send({ projectId: project.body.data.id, kind: "TASK", title: "Follow-up" })
      .expect(201);
    await admin
      .post(`/api/v1/collaboration/requirements/${requirement.id}/links`)
      .set("x-csrf-token", token)
      .send({ workItemId: extra.body.data.id })
      .expect(201);
    await admin
      .patch(`/api/v1/engineering/work/${converted.body.data.id}`)
      .set("x-csrf-token", token)
      .send({ version: 1, status: "DONE" })
      .expect(200);
    await eventually(async () => {
      const stillOpen = await admin.get("/api/v1/collaboration/requirements").set("x-csrf-token", token);
      expect(stillOpen.body.data.find((item: { id: string }) => item.id === requirement.id).status).toBe("IN_PROGRESS");
    });
    await admin
      .patch(`/api/v1/engineering/work/${extra.body.data.id}`)
      .set("x-csrf-token", token)
      .send({ version: 1, status: "DONE" })
      .expect(200);
    await eventually(async () => {
      const finished = await admin.get("/api/v1/collaboration/requirements").set("x-csrf-token", token);
      expect(finished.body.data.find((item: { id: string }) => item.id === requirement.id).status).toBe("COMPLETED");
    });

    const decision = await admin
      .post("/api/v1/collaboration/contributions")
      .set("x-csrf-token", token)
      .send({
        departmentId: engineering.id,
        typeId: decisionType.id,
        title: "Keep one organization",
        description: "Solektra Rwanda remains the only organization.",
      })
      .expect(201);
    await admin
      .post(`/api/v1/collaboration/contributions/${decision.body.data.id}/review`)
      .set("x-csrf-token", token)
      .send({ status: "APPROVED", notes: "Recorded." })
      .expect(201);
    const afterDecision = await admin.get("/api/v1/collaboration/requirements").set("x-csrf-token", token);
    const informational = afterDecision.body.data.find(
      (item: { contribution: { id: string } }) => item.contribution.id === decision.body.data.id,
    );
    await admin
      .post(`/api/v1/collaboration/requirements/${informational.id}/convert`)
      .set("x-csrf-token", token)
      .send({ projectId: project.body.data.id })
      .expect(422);

    const email = `collab-${Date.now()}@solektra.rw`;
    await admin
      .post("/api/v1/users")
      .set("x-csrf-token", token)
      .send({
        email,
        firstName: "Keza",
        lastName: "Employee",
        password: "Engineering1",
        departmentIds: [engineering.id],
        teamIds: [],
        roles: [{ roleKey: "employee", departmentId: engineering.id }],
      })
      .expect(201);
    const employee = request.agent(server());
    const employeeCsrf = await employee.get("/api/v1/auth/csrf");
    const employeeLogin = await employee
      .post("/api/v1/auth/login")
      .set("x-csrf-token", employeeCsrf.body.data.csrfToken)
      .send({ email, password: "Engineering1" })
      .expect(201);
    await employee
      .post(`/api/v1/collaboration/contributions/${outside.body.data.id}/review`)
      .set("x-csrf-token", employeeLogin.body.data.csrfToken)
      .send({ status: "APPROVED" })
      .expect(403);
    const employeeContribution = await employee
      .post("/api/v1/collaboration/contributions")
      .set("x-csrf-token", employeeLogin.body.data.csrfToken)
      .send({
        departmentId: engineering.id,
        typeId: requirementType.id,
        title: "Clarify the handoff",
        description: "Submitted by a participant.",
      })
      .expect(201);
    expect(employeeContribution.body.data.author.id).toBe(employeeLogin.body.data.user.id);
  });
});
