import { INestApplication } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { execSync } from "child_process";
import request from "supertest";
import { App } from "supertest/types";
import { AppModule } from "../src/app.module";
import { configureApp } from "../src/bootstrap";

describe("Platform foundation (e2e)", () => {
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
    if (app) {
      await app.close();
    }
  });

  it("rejects unauthenticated access to users", async () => {
    await request(server()).get("/api/v1/users").expect(401);
  });

  it("signs in the platform administrator and lists users", async () => {
    const agent = request.agent(server());
    const csrf = await agent.get("/api/v1/auth/csrf").expect(200);
    const login = await agent
      .post("/api/v1/auth/login")
      .set("x-csrf-token", csrf.body.data.csrfToken)
      .send({ email: "admin@solektra.rw", password: "SolektraAdmin1" })
      .expect(201);
    const users = await agent
      .get("/api/v1/users")
      .set("x-csrf-token", login.body.data.csrfToken)
      .expect(200);
    expect(users.body.data.some((user: { email: string }) => user.email === "admin@solektra.rw")).toBe(true);
  });

  it("does not reveal whether an email exists when the password is wrong", async () => {
    const agent = request.agent(server());
    const csrf = await agent.get("/api/v1/auth/csrf").expect(200);
    const response = await agent
      .post("/api/v1/auth/login")
      .set("x-csrf-token", csrf.body.data.csrfToken)
      .send({ email: "missing@solektra.rw", password: "SolektraAdmin1" })
      .expect(401);
    expect(response.body.message).toBe("The email or password is incorrect.");
  });

  it("prevents an employee from listing every user", async () => {
    const admin = request.agent(server());
    const adminCsrf = await admin.get("/api/v1/auth/csrf");
    const adminLogin = await admin
      .post("/api/v1/auth/login")
      .set("x-csrf-token", adminCsrf.body.data.csrfToken)
      .send({ email: "admin@solektra.rw", password: "SolektraAdmin1" })
      .expect(201);
    const token = adminLogin.body.data.csrfToken as string;
    const departments = await admin.get("/api/v1/departments").set("x-csrf-token", token).expect(200);
    const engineering = departments.body.data.find((department: { code: string }) => department.code === "ENG");
    const roles = await admin.get("/api/v1/roles").set("x-csrf-token", token).expect(200);
    expect(roles.body.data.find((role: { key: string }) => role.key === "employee")).toBeTruthy();

    const email = `dev-${Date.now()}@solektra.rw`;
    await admin
      .post("/api/v1/users")
      .set("x-csrf-token", token)
      .send({
        email,
        firstName: "Aline",
        lastName: "Developer",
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
      .get("/api/v1/users")
      .set("x-csrf-token", employeeLogin.body.data.csrfToken)
      .expect(403);
  });
});
