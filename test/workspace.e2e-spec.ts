import { INestApplication } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { execSync } from "child_process";
import request from "supertest";
import { App } from "supertest/types";
import { AppModule } from "../src/app.module";
import { configureApp } from "../src/bootstrap";

describe("Workspace services (e2e)", () => {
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

  it("searches visible records, stores a file, and keeps department modules separate", async () => {
    await request(server()).get("/api/v1/workspace/search?q=signal").expect(401);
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
    const name = `Signal ${Date.now().toString().slice(-5)}`;
    await admin
      .post("/api/v1/engineering/projects")
      .set("x-csrf-token", token)
      .send({ departmentId: engineering.id, key: `S${Date.now().toString().slice(-6)}`, name, ownerId: login.body.data.user.id })
      .expect(201);
    const found = await admin.get(`/api/v1/workspace/search?q=${encodeURIComponent(name)}`).set("x-csrf-token", token).expect(200);
    expect(found.body.data.some((result: { type: string; title: string }) => result.type === "project" && result.title === name)).toBe(true);

    const uploaded = await admin
      .post("/api/v1/workspace/files")
      .set("x-csrf-token", token)
      .field("departmentId", engineering.id)
      .attach("file", Buffer.from("hello solektra"), { filename: "note.txt", contentType: "text/plain" })
      .expect(201);
    const downloaded = await admin.get(`/api/v1/workspace/files/${uploaded.body.data.id}`).set("x-csrf-token", token).expect(200);
    expect(downloaded.text).toBe("hello solektra");

    const modules = await admin.get("/api/v1/workspace/modules").set("x-csrf-token", token).expect(200);
    expect(modules.body.data.departments.find((department: { code: string }) => department.code === "ENG").module).toBe("engineering");
    expect(modules.body.data.note).toContain("approved specification");

    const preferences = await admin
      .patch("/api/v1/notifications/preferences")
      .set("x-csrf-token", token)
      .send({ inApp: true, email: false })
      .expect(200);
    expect(preferences.body.data.email).toBe(false);

    const activity = await admin.get("/api/v1/workspace/activity").set("x-csrf-token", token).expect(200);
    expect(activity.body.data.length).toBeGreaterThan(0);
    const audit = await admin.get("/api/v1/audit").set("x-csrf-token", token).expect(200);
    expect(audit.body.data.some((entry: { action: string }) => entry.action === "files.upload")).toBe(true);
    expect(activity.body.data.some((entry: { message: string }) => entry.message.includes("files.upload"))).toBe(false);
  });

  it("finds a ticket by its reference and returns a link", async () => {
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
    const key = `R${Date.now().toString().slice(-5)}`;
    const project = await admin
      .post("/api/v1/engineering/projects")
      .set("x-csrf-token", token)
      .send({ departmentId: engineering.id, key, name: `Ref ${key}`, ownerId: login.body.data.user.id })
      .expect(201);
    const work = await admin
      .post("/api/v1/engineering/work")
      .set("x-csrf-token", token)
      .send({ projectId: project.body.data.id, kind: "TASK", title: "Reference lookup target", priority: "MEDIUM" })
      .expect(201);
    const reference = `${key}-${work.body.data.number}`;
    const found = await admin.get(`/api/v1/workspace/search?q=${encodeURIComponent(reference)}`).set("x-csrf-token", token).expect(200);
    const hit = found.body.data.find((result: { subtitle: string }) => result.subtitle === reference);
    expect(hit).toMatchObject({ type: "work", title: "Reference lookup target" });
    expect(hit.link).toBe(`/engineering/${project.body.data.id}/work/${work.body.data.id}`);
  });
});