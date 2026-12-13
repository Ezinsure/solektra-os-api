import { INestApplication } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { execSync } from "child_process";
import request from "supertest";
import { App } from "supertest/types";
import { AppModule } from "../src/app.module";
import { configureApp } from "../src/bootstrap";
import { PrismaService } from "../src/database/prisma.service";

interface Session {
  agent: ReturnType<typeof request.agent>;
  token: string;
  userId: string;
}

const PASSWORD = "Engineering1";
const stamp = Date.now().toString().slice(-7);

describe("Organization administration (e2e)", () => {
  let app: INestApplication;
  const server = () => app.getHttpServer() as App;
  const api = "/api/v1";

  let admin: Session;
  let deptAdmin: Session;
  let engineeringId: string;
  let salesId: string;

  async function login(email: string, password: string): Promise<Session> {
    const agent = request.agent(server());
    const csrf = await agent.get(`${api}/auth/csrf`);
    const response = await agent.post(`${api}/auth/login`).set("x-csrf-token", csrf.body.data.csrfToken).send({ email, password }).expect(201);
    return { agent, token: response.body.data.csrfToken, userId: response.body.data.user.id };
  }

  const get = (session: Session, path: string) => session.agent.get(`${api}${path}`).set("x-csrf-token", session.token);
  const post = (session: Session, path: string, body: object = {}) => session.agent.post(`${api}${path}`).set("x-csrf-token", session.token).send(body);
  const patch = (session: Session, path: string, body: object) => session.agent.patch(`${api}${path}`).set("x-csrf-token", session.token).send(body);
  const del = (session: Session, path: string) => session.agent.delete(`${api}${path}`).set("x-csrf-token", session.token);

  async function createUser(departmentId: string, label: string, roleKey: string, as: Session = admin) {
    const email = `${label}-${stamp}@solektra.rw`;
    const created = await post(as, "/users", {
      email,
      firstName: label[0].toUpperCase() + label.slice(1),
      lastName: "Tester",
      password: PASSWORD,
      departmentIds: [departmentId],
      teamIds: [],
      roles: [{ roleKey, departmentId }],
    }).expect(201);
    return { email, id: created.body.data.id as string };
  }

  async function rolesOf(userId: string): Promise<string[]> {
    const user = await get(admin, `/users/${userId}`).expect(200);
    return user.body.data.roleAssignments.map((assignment: { role: { key: string } }) => assignment.role.key).sort();
  }

  beforeAll(async () => {
    process.env.NODE_ENV = "test";
    process.env.DATABASE_URL = process.env.TEST_DATABASE_URL ?? "postgresql://solektra:solektra@127.0.0.1:54329/solektra_test?schema=public";
    process.env.SESSION_SECRET = "test-session-secret-with-32-characters-min";
    process.env.ADMIN_EMAIL = "admin@solektra.rw";
    process.env.ADMIN_PASSWORD = "SolektraAdmin1";
    execSync("npx prisma migrate deploy", { stdio: "inherit", env: process.env });
    app = await NestFactory.create(AppModule, { logger: ["error"], abortOnError: false });
    configureApp(app);
    await app.init();

    admin = await login("admin@solektra.rw", "SolektraAdmin1");
    const departments = await get(admin, "/departments").expect(200);
    engineeringId = departments.body.data.find((department: { code: string }) => department.code === "ENG").id;
    const sales = await post(admin, "/departments", { name: `Org ${stamp}`, code: `OG${stamp}` }).expect(201);
    salesId = sales.body.data.id;
    const deptAdminUser = await createUser(engineeringId, "deptadmin", "department_admin");
    deptAdmin = await login(deptAdminUser.email, PASSWORD);
  });

  afterAll(async () => {
    if (app) await app.close();
  });

  it("offers four roles", async () => {
    const roles = await get(admin, "/roles").expect(200);
    expect(roles.body.data.map((role: { key: string }) => role.key).sort()).toEqual(["department_admin", "employee", "platform_admin", "team_lead"]);
  });

  it("gives a team its leader and moves the team lead role with them", async () => {
    const first = await createUser(engineeringId, "leadone", "employee");
    const second = await createUser(engineeringId, "leadtwo", "employee");
    const outside = await createUser(salesId, "leadout", "employee");

    const created = await post(admin, "/teams", { departmentId: engineeringId, name: `Core ${stamp}`, leaderId: first.id }).expect(201);
    const teamId = created.body.data.id as string;
    expect(await rolesOf(first.id)).toEqual(["team_lead"]);
    const teams = await get(admin, "/teams").expect(200);
    const listed = teams.body.data.find((team: { id: string }) => team.id === teamId);
    expect(listed.leader.id).toBe(first.id);

    await patch(admin, `/teams/${teamId}`, { name: `Core ${stamp}`, leaderId: second.id }).expect(200);
    expect(await rolesOf(first.id)).toEqual(["employee"]);
    expect(await rolesOf(second.id)).toEqual(["team_lead"]);

    await patch(admin, `/teams/${teamId}`, { name: `Core ${stamp}`, leaderId: outside.id }).expect(422);
    await patch(admin, `/teams/${teamId}`, { name: `Core ${stamp}`, leaderId: null }).expect(200);
    expect(await rolesOf(second.id)).toEqual(["employee"]);

    await patch(admin, `/teams/${teamId}`, { name: `Core ${stamp}`, leaderId: first.id }).expect(200);
    await del(admin, `/teams/${teamId}`).expect(200);
    expect(await rolesOf(first.id)).toEqual(["employee"]);
    const after = await get(admin, "/teams").expect(200);
    expect(after.body.data.some((team: { id: string }) => team.id === teamId)).toBe(false);
  });

  it("adds and removes people on the team itself", async () => {
    const member = await createUser(engineeringId, "onteam", "employee");
    const outsider = await createUser(salesId, "offteam", "employee");
    const created = await post(admin, "/teams", { departmentId: engineeringId, name: `Roster ${stamp}` }).expect(201);
    const teamId = created.body.data.id as string;

    await post(admin, `/teams/${teamId}/members`, { userId: member.id }).expect(201);
    const listed = await get(admin, `/teams/${teamId}`).expect(200);
    expect(listed.body.data.members.map((person: { id: string }) => person.id)).toContain(member.id);

    await post(admin, `/teams/${teamId}/members`, { userId: outsider.id }).expect(422);
    await del(admin, `/teams/${teamId}/members/${member.id}`).expect(200);
    const after = await get(admin, `/teams/${teamId}`).expect(200);
    expect(after.body.data.members.map((person: { id: string }) => person.id)).not.toContain(member.id);

    await patch(admin, `/teams/${teamId}`, { name: `Roster ${stamp}`, leaderId: member.id }).expect(200);
    const refused = await del(admin, `/teams/${teamId}/members/${member.id}`).expect(422);
    expect(refused.body.message).toMatch(/team lead/i);

    const foreign = await post(admin, "/teams", { departmentId: salesId, name: `Roster foreign ${stamp}` }).expect(201);
    await post(deptAdmin, `/teams/${foreign.body.data.id}/members`, { userId: outsider.id }).expect(403);
    await get(deptAdmin, `/teams/${foreign.body.data.id}`).expect(403);
  });

  it("lets a department administrator edit teams only in their department", async () => {
    const team = await post(deptAdmin, "/teams", { departmentId: engineeringId, name: `Edit ${stamp}` }).expect(201);
    await patch(deptAdmin, `/teams/${team.body.data.id}`, { name: `Edited ${stamp}`, description: "Renamed" }).expect(200);
    const foreign = await post(admin, "/teams", { departmentId: salesId, name: `Foreign ${stamp}` }).expect(201);
    await patch(deptAdmin, `/teams/${foreign.body.data.id}`, { name: "Nope" }).expect(403);
    await del(deptAdmin, `/teams/${foreign.body.data.id}`).expect(403);
  });

  it("deactivates and reactivates a person, and protects administrators", async () => {
    const person = await createUser(engineeringId, "toggle", "employee");
    const target = await login(person.email, PASSWORD);

    await post(deptAdmin, `/users/${person.id}/deactivate`).expect(201);
    await get(target, "/auth/me").expect(401);
    await post(deptAdmin, `/users/${person.id}/reactivate`).expect(201);
    await login(person.email, PASSWORD);

    await post(deptAdmin, `/users/${admin.userId}/deactivate`).expect(403);
    await post(admin, `/users/${admin.userId}/deactivate`).expect(422);
    await del(admin, `/users/${admin.userId}`).expect(422);
    await del(deptAdmin, `/users/${person.id}`).expect(403);
  });

  it("deletes an account with no history and refuses one that has history", async () => {
    const fresh = await createUser(engineeringId, "fresh", "employee");
    await del(admin, `/users/${fresh.id}`).expect(200);
    await get(admin, `/users/${fresh.id}`).expect(404);

    const worker = await createUser(engineeringId, "worker", "team_lead");
    const workerSession = await login(worker.email, PASSWORD);
    const types = await get(admin, "/meetings/types").expect(200);
    await post(workerSession, "/meetings", { departmentId: engineeringId, typeId: types.body.data[0].id, title: "History", startsAt: "2026-12-20T08:00:00.000Z" }).expect(201);
    const refused = await del(admin, `/users/${worker.id}`).expect(409);
    expect(refused.body.message).toMatch(/Deactivate the account instead/);
    await get(admin, `/users/${worker.id}`).expect(200);
  });

  it("deletes a department only when it is empty", async () => {
    const empty = await post(admin, "/departments", { name: `Empty ${stamp}`, code: `EM${stamp}` }).expect(201);
    await del(admin, `/departments/${empty.body.data.id}`).expect(200);

    const refused = await del(admin, `/departments/${salesId}`).expect(409);
    expect(refused.body.message).toMatch(/still has/);
    await del(deptAdmin, `/departments/${empty.body.data.id}`).expect(403);

    const prisma = app.get(PrismaService);
    expect(await prisma.department.count({ where: { id: empty.body.data.id } })).toBe(0);
  });
});
