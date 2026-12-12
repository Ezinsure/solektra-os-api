import { INestApplication } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { execSync } from "child_process";
import pg from "pg";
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

describe("Engineering data foundation (e2e)", () => {
  let app: INestApplication;
  const server = () => app.getHttpServer() as App;
  const api = "/api/v1";

  let admin: Session;
  let member: Session;
  let outsider: Session;
  let engineeringId: string;
  let otherDepartmentId: string;
  let inactiveUserId: string;
  let projectId: string;
  let projectKey: string;

  async function login(email: string, password: string): Promise<Session> {
    const agent = request.agent(server());
    const csrf = await agent.get(`${api}/auth/csrf`);
    const response = await agent
      .post(`${api}/auth/login`)
      .set("x-csrf-token", csrf.body.data.csrfToken)
      .send({ email, password })
      .expect(201);
    return { agent, token: response.body.data.csrfToken, userId: response.body.data.user.id };
  }

  const get = (session: Session, path: string) => session.agent.get(`${api}${path}`).set("x-csrf-token", session.token);
  const post = (session: Session, path: string, body: object) =>
    session.agent.post(`${api}${path}`).set("x-csrf-token", session.token).send(body);
  const patch = (session: Session, path: string, body: object) =>
    session.agent.patch(`${api}${path}`).set("x-csrf-token", session.token).send(body);

  async function createUser(departmentId: string, label: string, roleKey = "employee") {
    const email = `${label}-${stamp}@solektra.rw`;
    const created = await post(admin, "/users", {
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

  async function createTask(title: string, extra: object = {}) {
    const response = await post(admin, "/engineering/work", { projectId, kind: "TASK", title, ...extra }).expect(201);
    return response.body.data as { id: string; version: number; reference: string; status: string };
  }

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

    admin = await login("admin@solektra.rw", "SolektraAdmin1");
    const departments = await get(admin, "/departments").expect(200);
    engineeringId = departments.body.data.find((department: { code: string }) => department.code === "ENG").id;
    const other = await post(admin, "/departments", { name: `Finance ${stamp}`, code: `FN${stamp}` }).expect(201);
    otherDepartmentId = other.body.data.id;

    const memberUser = await createUser(engineeringId, "member");
    const outsiderUser = await createUser(otherDepartmentId, "outsider");
    const inactive = await createUser(engineeringId, "inactive");
    inactiveUserId = inactive.id;
    await post(admin, `/users/${inactive.id}/deactivate`, {}).expect(201);
    member = await login(memberUser.email, PASSWORD);
    outsider = await login(outsiderUser.email, PASSWORD);

    projectKey = `F${stamp}`;
    const project = await post(admin, "/engineering/projects", {
      departmentId: engineeringId,
      key: projectKey,
      name: "Foundation project",
      ownerId: admin.userId,
    }).expect(201);
    projectId = project.body.data.id;
  });

  afterAll(async () => {
    if (app) await app.close();
  });

  it("creates a ticket at version 1 with a first history entry and validates the request", async () => {
    const created = await post(admin, "/engineering/work", {
      projectId,
      kind: "TASK",
      title: "  Design the board  ",
      priority: "HIGH",
      dueDate: "2026-12-30",
    }).expect(201);
    expect(created.body.data).toMatchObject({
      title: "Design the board",
      version: 1,
      status: "BACKLOG",
      priority: "HIGH",
      reporter: { id: admin.userId },
      commentCount: 0,
    });
    expect(created.body.data.reference).toMatch(new RegExp(`^${projectKey}-\\d+$`));

    const history = await get(admin, `/engineering/work/${created.body.data.id}/history`).expect(200);
    expect(history.body.data).toHaveLength(1);
    expect(history.body.data[0]).toMatchObject({ type: "CREATED", toValue: "BACKLOG", actor: { id: admin.userId } });

    await post(admin, "/engineering/work", { projectId, kind: "TASK", title: "   " }).expect(422);
    await post(admin, "/engineering/work", { projectId, kind: "TASK", title: "Ok", version: 5 }).expect(422);
    await post(admin, "/engineering/work", { projectId, kind: "TASK", title: "Ok", dueDate: "2026-02-30" }).expect(422);
    await post(admin, "/engineering/work", { projectId, kind: "TASK", title: "Ok", severity: "MAJOR" }).expect(422);
    await post(admin, "/engineering/work", { projectId: "not-a-uuid", kind: "TASK", title: "Ok" }).expect(422);
  });

  it("numbers tickets without gaps when many are created at once", async () => {
    const created = await Promise.all(Array.from({ length: 5 }, (_, index) => createTask(`Parallel ${index}`)));
    const numbers = created.map((item) => Number(item.reference.split("-")[1])).sort((a, b) => a - b);
    expect(new Set(numbers).size).toBe(5);
    expect(numbers[4] - numbers[0]).toBe(4);
  });

  it("paginates the work list on the server and caps the page size", async () => {
    await createTask("Pagination one");
    await createTask("Pagination two");
    const first = await get(admin, `/engineering/work?projectId=${projectId}&limit=2&sort=createdAt&order=asc`).expect(200);
    expect(first.body.data).toHaveLength(2);
    expect(first.body.pagination).toMatchObject({ page: 1, limit: 2 });
    expect(first.body.pagination.total).toBeGreaterThanOrEqual(4);
    const second = await get(admin, `/engineering/work?projectId=${projectId}&limit=2&page=2&sort=createdAt&order=asc`).expect(200);
    const firstIds = first.body.data.map((item: { id: string }) => item.id);
    expect(second.body.data.every((item: { id: string }) => !firstIds.includes(item.id))).toBe(true);

    await get(admin, `/engineering/work?limit=101`).expect(422);
    await get(admin, `/engineering/work?sort=password`).expect(422);
    await get(admin, `/engineering/work?status=NOPE`).expect(422);
    const search = await get(admin, `/engineering/work?projectId=${projectId}&search=pagination%20two`).expect(200);
    expect(search.body.data.map((item: { title: string }) => item.title)).toEqual(["Pagination two"]);
  });

  it("lets only one of two concurrent updates win and returns the current ticket to the other", async () => {
    const item = await createTask("Contended ticket");
    const results = await Promise.all([
      patch(admin, `/engineering/work/${item.id}`, { version: item.version, status: "TODO" }),
      patch(admin, `/engineering/work/${item.id}`, { version: item.version, status: "IN_PROGRESS" }),
    ]);
    const statuses = results.map((result) => result.status).sort();
    expect(statuses).toEqual([200, 409]);
    const loser = results.find((result) => result.status === 409)!;
    expect(loser.body).toMatchObject({ success: false, code: "VERSION_CONFLICT" });
    expect(loser.body.data).toMatchObject({ id: item.id, version: 2 });
    const winner = results.find((result) => result.status === 200)!;
    expect(winner.body.data.version).toBe(2);
    expect(loser.body.data.status).toBe(winner.body.data.status);

    const history = await get(admin, `/engineering/work/${item.id}/history`).expect(200);
    expect(history.body.data.filter((entry: { type: string }) => entry.type === "STATUS")).toHaveLength(1);

    // Retrying against the version from the conflict response succeeds.
    await patch(admin, `/engineering/work/${item.id}`, { version: 2, status: "IN_REVIEW" }).expect(200);
    await patch(admin, `/engineering/work/${item.id}`, { version: 2, status: "DONE" }).expect(409);
  });

  it("records who changed what, in order, and ignores no-op updates", async () => {
    const item = await createTask("Tracked ticket");
    const first = await patch(admin, `/engineering/work/${item.id}`, {
      version: 1,
      status: "TODO",
      priority: "CRITICAL",
      complexity: 5,
      assigneeId: member.userId,
    }).expect(200);
    expect(first.body.data).toMatchObject({ version: 2, status: "TODO", priority: "CRITICAL", complexity: 5 });
    expect(first.body.data.assignee).toMatchObject({ id: member.userId });

    const noop = await patch(admin, `/engineering/work/${item.id}`, { version: 2, status: "TODO" }).expect(200);
    expect(noop.body.data.version).toBe(2);

    await patch(admin, `/engineering/work/${item.id}`, { version: 2, assigneeId: null, dueDate: "2026-12-31" }).expect(200);

    const history = await get(admin, `/engineering/work/${item.id}/history`).expect(200);
    const types = history.body.data.map((entry: { type: string }) => entry.type);
    expect(types[0]).toBe("CREATED");
    expect(types).toEqual(expect.arrayContaining(["STATUS", "PRIORITY", "COMPLEXITY", "ASSIGNEE", "DUE_DATE"]));
    expect(types).toHaveLength(7);
    const assigned = history.body.data.find((entry: { type: string; toUser: unknown }) => entry.type === "ASSIGNEE" && entry.toUser);
    expect(assigned).toMatchObject({ toUser: { id: member.userId }, fromUser: null, actor: { id: admin.userId } });
    const removed = history.body.data.find((entry: { type: string; toUser: unknown }) => entry.type === "ASSIGNEE" && !entry.toUser);
    expect(removed).toMatchObject({ fromUser: { id: member.userId } });
    const times = history.body.data.map((entry: { createdAt: string }) => new Date(entry.createdAt).getTime());
    expect([...times].sort((a, b) => a - b)).toEqual(times);

    const detail = await get(admin, `/engineering/work/${item.id}`).expect(200);
    expect(detail.body.data).toMatchObject({ version: 3, reference: item.reference, dependsOn: [], blocks: [] });
    expect(detail.body.data.stageTimes.map((stage: { status: string }) => stage.status)).toEqual(["BACKLOG", "TODO"]);
    expect(detail.body.data.stageTimes.every((stage: { seconds: number }) => stage.seconds >= 0)).toBe(true);

    const finished = await createTask("Finished quickly");
    await patch(admin, `/engineering/work/${finished.id}`, { version: 1, status: "DONE" }).expect(200);
    const done = await get(admin, `/engineering/work/${finished.id}`).expect(200);
    const doneStage = done.body.data.stageTimes.find((stage: { status: string }) => stage.status === "DONE");
    expect(doneStage.seconds).toBe(0);
  });

  it("applies the workflow rules for blocked work and for closing bugs", async () => {
    const task = await createTask("Needs a reason");
    await patch(admin, `/engineering/work/${task.id}`, { version: 1, status: "BLOCKED" }).expect(422);
    const blocked = await patch(admin, `/engineering/work/${task.id}`, {
      version: 1,
      status: "BLOCKED",
      reason: "Waiting for the supplier API",
    }).expect(200);
    expect(blocked.body.data.blockedReason).toBe("Waiting for the supplier API");
    const history = await get(admin, `/engineering/work/${task.id}/history`).expect(200);
    expect(history.body.data.find((entry: { type: string }) => entry.type === "STATUS").reason).toBe("Waiting for the supplier API");
    const resumed = await patch(admin, `/engineering/work/${task.id}`, { version: 2, status: "IN_PROGRESS" }).expect(200);
    expect(resumed.body.data.blockedReason).toBeNull();
    await patch(admin, `/engineering/work/${task.id}`, { version: 3, status: "RESOLVED" }).expect(422);

    const bug = await post(admin, "/engineering/work", { projectId, kind: "BUG", title: "Crash on save", severity: "MAJOR" }).expect(201);
    expect(bug.body.data.status).toBe("REPORTED");
    await patch(admin, `/engineering/work/${bug.body.data.id}`, { version: 1, status: "CLOSED" }).expect(422);
    const resolved = await patch(admin, `/engineering/work/${bug.body.data.id}`, { version: 1, status: "RESOLVED" }).expect(200);
    expect(resolved.body.data.completedAt).toBeTruthy();
    await patch(admin, `/engineering/work/${bug.body.data.id}`, { version: 2, status: "CLOSED" }).expect(200);
  });

  it("only allows active members of the project's department to be assigned", async () => {
    const item = await createTask("Assignment checks");
    await patch(admin, `/engineering/work/${item.id}`, { version: 1, assigneeId: outsider.userId }).expect(422);
    await patch(admin, `/engineering/work/${item.id}`, { version: 1, assigneeId: inactiveUserId }).expect(422);
    await patch(admin, `/engineering/work/${item.id}`, { version: 1, assigneeId: "00000000-0000-4000-8000-000000000000" }).expect(422);
    await post(admin, "/engineering/work", { projectId, kind: "TASK", title: "Bad assignee", assigneeId: outsider.userId }).expect(422);

    const people = await get(admin, `/engineering/projects/${projectId}/assignable`).expect(200);
    const ids = people.body.data.map((person: { id: string }) => person.id);
    expect(ids).toContain(member.userId);
    expect(ids).not.toContain(outsider.userId);
    expect(ids).not.toContain(inactiveUserId);
    expect(Object.keys(people.body.data[0]).sort()).toEqual(["firstName", "id", "lastName"]);

    const ok = await patch(admin, `/engineering/work/${item.id}`, { version: 1, assigneeId: member.userId }).expect(200);
    expect(ok.body.data.assignee.id).toBe(member.userId);
  });

  it("keeps tickets, projects, history and comments of one department away from another", async () => {
    const item = await createTask("Engineering only");
    const path = `/engineering/work/${item.id}`;
    await get(outsider, path).expect(404);
    await get(outsider, `${path}/history`).expect(404);
    await get(outsider, `${path}/comments`).expect(404);
    await patch(outsider, path, { version: 1, status: "TODO" }).expect(404);
    await post(outsider, `${path}/comments`, { body: "Hello" }).expect(404);
    await get(outsider, `/engineering/projects/${projectId}`).expect(404);
    await get(outsider, `/engineering/projects/${projectId}/assignable`).expect(404);
    await post(outsider, "/engineering/work", { projectId, kind: "BUG", title: "Cross department" }).expect(404);

    const list = await get(outsider, `/engineering/work?limit=100`).expect(200);
    expect(list.body.data.some((entry: { id: string }) => entry.id === item.id)).toBe(false);
    const projects = await get(outsider, `/engineering/projects`).expect(200);
    expect(projects.body.data.some((entry: { id: string }) => entry.id === projectId)).toBe(false);
    const options = await get(outsider, `/engineering/projects/options`).expect(200);
    expect(options.body.data.some((entry: { id: string }) => entry.id === projectId)).toBe(false);
    const filtered = await get(outsider, `/engineering/projects?departmentId=${engineeringId}`).expect(200);
    expect(filtered.body.data).toEqual([]);

    const untouched = await get(admin, path).expect(200);
    expect(untouched.body.data.version).toBe(1);
  });

  it("lets an employee change only the tickets they are involved in", async () => {
    const mine = await createTask("Assigned to the member");
    const notMine = await createTask("Someone else's");
    await patch(admin, `/engineering/work/${mine.id}`, { version: 1, assigneeId: member.userId }).expect(200);
    await patch(member, `/engineering/work/${mine.id}`, { version: 2, status: "IN_PROGRESS" }).expect(200);
    await patch(member, `/engineering/work/${notMine.id}`, { version: 1, status: "IN_PROGRESS" }).expect(403);
    await patch(member, `/engineering/work/${mine.id}`, { version: 3, assigneeId: null }).expect(403);
    const readable = await get(member, `/engineering/work/${notMine.id}`).expect(200);
    expect(readable.body.data.id).toBe(notMine.id);
  });

  it("stores comments and returns them in pages", async () => {
    const item = await createTask("Discussion");
    await post(admin, `/engineering/work/${item.id}/comments`, { body: "First" }).expect(201);
    await post(member, `/engineering/work/${item.id}/comments`, { body: "Second" }).expect(201);
    await post(admin, `/engineering/work/${item.id}/comments`, { body: "" }).expect(422);
    await post(admin, `/engineering/work/${item.id}/comments`, { body: "x".repeat(5001) }).expect(422);
    const page = await get(admin, `/engineering/work/${item.id}/comments?limit=1`).expect(200);
    expect(page.body.data).toHaveLength(1);
    expect(page.body.pagination).toMatchObject({ total: 2, totalPages: 2 });
    expect(page.body.data[0]).toMatchObject({ body: "First", author: { id: admin.userId } });
    const detail = await get(admin, `/engineering/work/${item.id}`).expect(200);
    expect(detail.body.data.commentCount).toBe(2);
  });

  it("summarises a project with effort based progress and manages membership", async () => {
    const key = `S${stamp}`;
    const project = await post(admin, "/engineering/projects", {
      departmentId: engineeringId,
      key,
      name: "Summary project",
      ownerId: admin.userId,
    }).expect(201);
    const id = project.body.data.id as string;
    const big = await post(admin, "/engineering/work", { projectId: id, kind: "TASK", title: "Big", complexity: 6 }).expect(201);
    await post(admin, "/engineering/work", { projectId: id, kind: "TASK", title: "Small one", complexity: 1 }).expect(201);
    await post(admin, "/engineering/work", { projectId: id, kind: "TASK", title: "Small two", complexity: 1, dueDate: "2020-01-01" }).expect(201);
    await patch(admin, `/engineering/work/${big.body.data.id}`, { version: 1, status: "DONE" }).expect(200);

    const detail = await get(admin, `/engineering/projects/${id}`).expect(200);
    expect(detail.body.data).toMatchObject({
      totalCount: 3,
      doneCount: 1,
      openCount: 2,
      overdueCount: 1,
      progress: 75,
      canUpdate: true,
      canManageMembers: true,
    });
    expect(detail.body.data).not.toHaveProperty("nextNumber");
    expect(detail.body.data.members).toHaveLength(1);

    const list = await get(admin, `/engineering/projects?search=${key}`).expect(200);
    expect(list.body.data).toHaveLength(1);
    expect(list.body.data[0]).toMatchObject({ progress: 75, totalCount: 3, openCount: 2 });
    expect(list.body.pagination.total).toBe(1);

    await post(admin, `/engineering/projects/${id}/members`, { userId: outsider.userId }).expect(422);
    await post(admin, `/engineering/projects/${id}/members`, { userId: inactiveUserId }).expect(422);
    await post(admin, `/engineering/projects/${id}/members`, { userId: member.userId }).expect(201);
    await post(member, `/engineering/projects/${id}/members`, { userId: member.userId }).expect(403);
    const withMember = await get(admin, `/engineering/projects/${id}`).expect(200);
    expect(withMember.body.data.members).toHaveLength(2);
    await admin.agent
      .delete(`${api}/engineering/projects/${id}/members/${admin.userId}`)
      .set("x-csrf-token", admin.token)
      .expect(422);
    await admin.agent
      .delete(`${api}/engineering/projects/${id}/members/${member.userId}`)
      .set("x-csrf-token", admin.token)
      .expect(200);

    const updated = await patch(admin, `/engineering/projects/${id}`, { status: "ACTIVE", targetDate: "2027-03-01" }).expect(200);
    expect(updated.body.data).toMatchObject({ status: "ACTIVE" });
    await patch(admin, `/engineering/projects/${id}`, { startDate: "2027-04-01" }).expect(422);
    await patch(admin, `/engineering/projects/${id}`, { ownerId: outsider.userId }).expect(422);
    const audit = await app.get(PrismaService).auditLog.findFirst({
      where: { resourceId: id, action: "projects.update" },
      orderBy: { createdAt: "desc" },
    });
    expect(audit?.metadata).toMatchObject({ status: { from: "PLANNING", to: "ACTIVE" } });
  });

  it("returns a project key conflict and offers a small options list", async () => {
    await post(admin, "/engineering/projects", {
      departmentId: engineeringId,
      key: projectKey.toLowerCase(),
      name: "Duplicate key",
      ownerId: admin.userId,
    }).expect(409);
    await post(admin, "/engineering/projects", {
      departmentId: engineeringId,
      key: "1bad",
      name: "Bad key",
      ownerId: admin.userId,
    }).expect(422);
    const options = await get(admin, "/engineering/projects/options").expect(200);
    const option = options.body.data.find((entry: { id: string }) => entry.id === projectId);
    expect(Object.keys(option).sort()).toEqual(["departmentId", "id", "key", "name"]);
  });

  it("refuses to change or delete ticket history at the database level", async () => {
    const item = await createTask("Immutable history");
    const prisma = app.get(PrismaService);
    await expect(
      prisma.$executeRaw`UPDATE work_item_history SET reason = 'tampered' WHERE work_item_id = ${item.id}::uuid`,
    ).rejects.toThrow(/append-only/);
    await expect(prisma.$executeRaw`DELETE FROM work_item_history WHERE work_item_id = ${item.id}::uuid`).rejects.toThrow(/append-only/);
    await expect(prisma.$executeRaw`TRUNCATE work_item_history`).rejects.toThrow(/append-only/);
    const history = await get(admin, `/engineering/work/${item.id}/history`).expect(200);
    expect(history.body.data).toHaveLength(1);
  });

  it("keeps the number of database statements per request small", async () => {
    const proto = pg.Client.prototype as unknown as { query: (...args: unknown[]) => unknown };
    const original = proto.query;
    let statements = 0;
    proto.query = function (this: unknown, ...args: unknown[]) {
      statements += 1;
      return original.apply(this, args);
    };
    const measure = async (action: () => Promise<unknown>) => {
      await new Promise((resolve) => setTimeout(resolve, 500));
      statements = 0;
      await action();
      return statements;
    };
    try {
      const item = await createTask("Counted");
      await get(admin, "/auth/me").expect(200);
      const baseline = await measure(() => get(admin, "/auth/me").expect(200));
      const update = await measure(() => patch(admin, `/engineering/work/${item.id}`, { version: 1, status: "TODO", priority: "HIGH" }).expect(200));
      const reassign = await measure(() =>
        patch(admin, `/engineering/work/${item.id}`, { version: 2, assigneeId: member.userId }).expect(200),
      );
      const create = await measure(() => post(admin, "/engineering/work", { projectId, kind: "TASK", title: "Counted create" }).expect(201));
      const list = await measure(() => get(admin, `/engineering/work?projectId=${projectId}&limit=25`).expect(200));
      const history = await measure(() => get(admin, `/engineering/work/${item.id}/history`).expect(200));
      console.log("statements per request", { baseline, update, reassign, create, list, history });
      // Figures are taken when the response is sent, so they include the session work every request does but not post-commit side effects.
      expect(update - baseline).toBeLessThanOrEqual(2);
      expect(reassign - baseline).toBeLessThanOrEqual(3);
      expect(create - baseline).toBeLessThanOrEqual(2);
      expect(list - baseline).toBeLessThanOrEqual(2);
      expect(history - baseline).toBeLessThanOrEqual(2);
    } finally {
      proto.query = original;
    }
  });
});
