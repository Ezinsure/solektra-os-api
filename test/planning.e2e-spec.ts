import { INestApplication } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { execSync } from "child_process";
import request from "supertest";
import { App } from "supertest/types";
import { AppModule } from "../src/app.module";
import { configureApp } from "../src/bootstrap";

interface Session {
  agent: ReturnType<typeof request.agent>;
  token: string;
  userId: string;
}

interface Item {
  id: string;
  reference: string;
  version: number;
  status: string;
  priority: string;
  rank: number;
  sprintId: string | null;
}

const PASSWORD = "Engineering1";
const stamp = Date.now().toString().slice(-7);

describe("Boards, backlog, and sprints (e2e)", () => {
  let app: INestApplication;
  const server = () => app.getHttpServer() as App;
  const api = "/api/v1";

  let admin: Session;
  let lead: Session;
  let worker: Session;
  let bystander: Session;
  let outsider: Session;
  let engineeringId: string;
  let otherDepartmentId: string;
  let projectId: string;
  let workerId: string;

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

  async function createUser(departmentId: string, label: string, roleKey: string) {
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

  async function task(title: string, extra: object = {}, kind = "TASK") {
    return (await post(lead, "/engineering/work", { projectId, kind, title, ...extra }).expect(201)).body.data as Item;
  }

  const item = async (session: Session, id: string) => (await get(session, `/engineering/work/${id}`).expect(200)).body.data as Item;
  const history = async (id: string) => (await get(admin, `/engineering/work/${id}/history?limit=50`).expect(200)).body.data as Array<{ type: string; fromValue: string | null; toValue: string | null; reason: string | null }>;
  const sprint = async (name?: string) => (await post(lead, `/engineering/projects/${projectId}/sprints`, name ? { name } : {}).expect(201)).body.data as { id: string; version: number; name: string; status: string };
  const backlog = async (session = lead) => ((await get(session, `/engineering/projects/${projectId}/planning`).expect(200)).body.data.backlog as Item[]).map((entry) => entry.id);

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
    otherDepartmentId = (await post(admin, "/departments", { name: `Plan ${stamp}`, code: `PL${stamp}` }).expect(201)).body.data.id;

    const leadUser = await createUser(engineeringId, "planlead", "team_lead");
    const workerUser = await createUser(engineeringId, "planworker", "employee");
    const bystanderUser = await createUser(engineeringId, "planbystander", "employee");
    const outsiderUser = await createUser(otherDepartmentId, "planoutsider", "employee");
    workerId = workerUser.id;
    lead = await login(leadUser.email, PASSWORD);
    worker = await login(workerUser.email, PASSWORD);
    bystander = await login(bystanderUser.email, PASSWORD);
    outsider = await login(outsiderUser.email, PASSWORD);

    const project = await post(admin, "/engineering/projects", { departmentId: engineeringId, key: `PL${stamp.slice(-4)}`, name: `Planning ${stamp}`, ownerId: admin.userId }).expect(201);
    projectId = project.body.data.id;
  });

  afterAll(async () => {
    if (app) await app.close();
  });

  describe("ranking", () => {
    it("lists the backlog in the order tickets were added, then reorders without changing versions", async () => {
      const a = await task("Rank A");
      const b = await task("Rank B");
      const c = await task("Rank C");
      expect(c.rank).toBeGreaterThan(b.rank);
      expect(b.rank).toBeGreaterThan(a.rank);
      const before = (await backlog()).filter((id) => [a.id, b.id, c.id].includes(id));
      expect(before).toEqual([a.id, b.id, c.id]);

      const moved = await post(lead, `/engineering/work/${c.id}/rank`, { beforeId: a.id }).expect(201);
      expect(moved.body.data.id).toBe(c.id);
      const after = (await backlog()).filter((id) => [a.id, b.id, c.id].includes(id));
      expect(after).toEqual([c.id, a.id, b.id]);
      expect((await item(lead, c.id)).version).toBe(1);

      await post(lead, `/engineering/work/${c.id}/rank`, { afterId: b.id }).expect(201);
      expect((await backlog()).filter((id) => [a.id, b.id, c.id].includes(id))).toEqual([a.id, b.id, c.id]);
    });

    it("refuses an anchor that is not in the project, both anchors, and people who may not change the ticket", async () => {
      const a = await task("Guarded A");
      const b = await task("Guarded B");
      await post(lead, `/engineering/work/${a.id}/rank`, { beforeId: "00000000-0000-4000-8000-000000000000" }).expect(422);
      await post(lead, `/engineering/work/${a.id}/rank`, { beforeId: b.id, afterId: b.id }).expect(422);
      await post(lead, `/engineering/work/${a.id}/rank`, { beforeId: a.id }).expect(422);
      await post(bystander, `/engineering/work/${a.id}/rank`, { beforeId: b.id }).expect(403);
      await post(outsider, `/engineering/work/${a.id}/rank`, { beforeId: b.id }).expect(404);
    });

    it("renumbers when tickets share a rank and keeps the requested order", async () => {
      const first = await task("Tie one");
      const second = await task("Tie two");
      const third = await task("Tie three");
      // Squeeze all three together so there is no gap to use.
      for (const [entry, rank] of [[first, 900_000], [second, 900_001], [third, 900_002]] as const) {
        await patch(admin, `/engineering/work/${entry.id}`, { version: 1, rank }).expect(200);
      }
      await post(lead, `/engineering/work/${third.id}/rank`, { beforeId: second.id }).expect(201);
      const order = (await backlog()).filter((id) => [first.id, second.id, third.id].includes(id));
      expect(order).toEqual([first.id, third.id, second.id]);
    });
  });

  describe("sprints", () => {
    it("lets only people who manage sprints create them, and rejects bad dates", async () => {
      await post(worker, `/engineering/projects/${projectId}/sprints`, { name: "Nope" }).expect(403);
      await post(outsider, `/engineering/projects/${projectId}/sprints`, { name: "Nope" }).expect(403);
      await post(lead, `/engineering/projects/${projectId}/sprints`, { name: "Backwards", startsOn: "2026-12-20", endsOn: "2026-12-10" }).expect(422);
      const created = await sprint("Sprint named");
      expect(created.status).toBe("PLANNED");
      await patch(lead, `/engineering/sprints/${created.id}`, { version: 1, name: "Sprint renamed", goal: "Ship the board" }).expect(200);
      await patch(lead, `/engineering/sprints/${created.id}`, { version: 1, name: "Stale" }).expect(409);
      await del(lead, `/engineering/sprints/${created.id}`).expect(200);
    });

    it("moves a ticket into a sprint, starts it, and shows it on the board with history", async () => {
      const planned = await sprint("Run one");
      const ticket = await task("In the sprint");
      expect(ticket.status).toBe("BACKLOG");

      const added = await patch(lead, `/engineering/work/${ticket.id}`, { version: ticket.version, sprintId: planned.id }).expect(200);
      expect(added.body.data.status).toBe("TODO");
      expect(added.body.data.sprint.name).toBe("Run one");

      const plan = await get(lead, `/engineering/projects/${projectId}/planning`).expect(200);
      const planned_ = plan.body.data.sprints.find((entry: { id: string }) => entry.id === planned.id);
      expect(planned_.items.map((entry: Item) => entry.id)).toEqual([ticket.id]);
      expect(plan.body.data.backlog.map((entry: Item) => entry.id)).not.toContain(ticket.id);

      await post(lead, `/engineering/sprints/${planned.id}/start`, { version: 1 }).expect(201);
      const board = await get(worker, `/engineering/projects/${projectId}/board`).expect(200);
      expect(board.body.data.mode).toBe("sprint");
      expect(board.body.data.sprint.id).toBe(planned.id);
      expect(board.body.data.items.map((entry: Item) => entry.id)).toEqual([ticket.id]);
      expect(board.body.data.canManage).toBe(false);

      const types = (await history(ticket.id)).map((row) => row.type);
      expect(types).toEqual(expect.arrayContaining(["CREATED", "SPRINT", "STATUS"]));

      // Clean up for the next test: finish the sprint and send the ticket back.
      await post(lead, `/engineering/sprints/${planned.id}/complete`, { version: 2 }).expect(201);
    });

    it("allows one active sprint at a time", async () => {
      const first = await sprint("Active one");
      const second = await sprint("Active two");
      await post(lead, `/engineering/sprints/${first.id}/start`, { version: 1 }).expect(201);
      const clash = await post(lead, `/engineering/sprints/${second.id}/start`, { version: 1 }).expect(409);
      expect(clash.body.message).toContain("already active");
      await post(lead, `/engineering/sprints/${first.id}/complete`, { version: 2 }).expect(201);
      await del(lead, `/engineering/sprints/${second.id}`).expect(200);
    });

    it("completes a sprint, records what finished, and carries the rest as chosen", async () => {
      const current = await sprint("Carry from");
      const next = await sprint("Carry to");
      const done = await task("Will finish");
      const open = await task("Will carry");
      const blocked = await task("Stays blocked");
      for (const entry of [done, open, blocked]) {
        await patch(lead, `/engineering/work/${entry.id}`, { version: 1, sprintId: current.id }).expect(200);
      }
      await post(lead, `/engineering/sprints/${current.id}/start`, { version: 1 }).expect(201);
      await patch(lead, `/engineering/work/${done.id}`, { version: 2, status: "DONE" }).expect(200);
      await patch(lead, `/engineering/work/${blocked.id}`, { version: 2, status: "BLOCKED", reason: "Waiting on access" }).expect(200);

      await post(lead, `/engineering/sprints/${current.id}/complete`, { version: 1 }).expect(409);
      await post(lead, `/engineering/sprints/${current.id}/complete`, { version: 2, carryTo: "00000000-0000-4000-8000-000000000000" }).expect(422);
      const completed = await post(lead, `/engineering/sprints/${current.id}/complete`, { version: 2, carryTo: next.id }).expect(201);
      expect(completed.body.data).toMatchObject({ status: "COMPLETED", committedCount: 3, completedCount: 1, carriedCount: 2 });

      expect((await item(lead, done.id)).sprintId).toBe(current.id);
      const carriedOpen = await item(lead, open.id);
      expect(carriedOpen.sprintId).toBe(next.id);
      expect(carriedOpen.status).toBe("TODO");
      expect((await item(lead, blocked.id)).status).toBe("BLOCKED");
      const moves = (await history(open.id)).filter((row) => row.type === "SPRINT");
      expect(moves.map((row) => [row.fromValue, row.toValue])).toEqual([[null, "Carry from"], ["Carry from", "Carry to"]]);

      const plan = await get(lead, `/engineering/projects/${projectId}/planning`).expect(200);
      expect(plan.body.data.history.map((entry: { id: string }) => entry.id)).toContain(current.id);
      const late = await task("Too late for that sprint");
      await patch(lead, `/engineering/work/${late.id}`, { version: 1, sprintId: current.id }).expect(422);

      // Completing the next sprint with no target returns unfinished tasks to the backlog.
      await post(lead, `/engineering/sprints/${next.id}/start`, { version: 1 }).expect(201);
      await post(lead, `/engineering/sprints/${next.id}/complete`, { version: 2 }).expect(201);
      const returned = await item(lead, open.id);
      expect(returned.sprintId).toBeNull();
      expect(returned.status).toBe("BACKLOG");
      expect(await backlog()).toContain(open.id);
      expect((await history(open.id)).map((row) => row.type)).toEqual(expect.arrayContaining(["STATUS"]));
    });

    it("deletes only planned sprints and returns their tickets to the backlog", async () => {
      const planned = await sprint("Disposable");
      const ticket = await task("Was planned");
      await patch(lead, `/engineering/work/${ticket.id}`, { version: 1, sprintId: planned.id }).expect(200);
      await del(lead, `/engineering/sprints/${planned.id}`).expect(200);
      const back = await item(lead, ticket.id);
      expect(back.sprintId).toBeNull();
      expect(back.status).toBe("BACKLOG");

      const active = await sprint("Cannot delete");
      await post(lead, `/engineering/sprints/${active.id}/start`, { version: 1 }).expect(201);
      await del(lead, `/engineering/sprints/${active.id}`).expect(422);
      await post(lead, `/engineering/sprints/${active.id}/complete`, { version: 2 }).expect(201);
    });

    it("keeps a sprint of another project out of reach", async () => {
      const other = await post(admin, "/engineering/projects", { departmentId: engineeringId, key: `OT${stamp.slice(-4)}`, name: `Other ${stamp}`, ownerId: admin.userId }).expect(201);
      const foreign = (await post(admin, `/engineering/projects/${other.body.data.id}/sprints`, { name: "Foreign" }).expect(201)).body.data;
      const ticket = await task("Wrong sprint");
      await patch(lead, `/engineering/work/${ticket.id}`, { version: 1, sprintId: foreign.id }).expect(422);
    });
  });

  describe("bulk changes", () => {
    it("changes several tickets and reports exactly which ones failed and why", async () => {
      const one = await task("Bulk one");
      const two = await task("Bulk two");
      const bug = await task("Bulk bug", {}, "BUG");
      const result = await post(lead, "/engineering/work/bulk", { ids: [one.id, two.id, bug.id], status: "TODO" }).expect(201);
      expect(result.body.data.updated.sort()).toEqual([one.id, two.id].sort());
      expect(result.body.data.failed).toHaveLength(1);
      expect(result.body.data.failed[0]).toMatchObject({ id: bug.id });
      expect(result.body.data.failed[0].message).toContain("not valid");
      expect((await item(lead, one.id)).status).toBe("TODO");
      expect((await item(lead, bug.id)).status).toBe("REPORTED");
      expect((await history(two.id)).some((row) => row.type === "STATUS" && row.toValue === "TODO")).toBe(true);
    });

    it("assigns and sets priority in one go, and needs a reason to block", async () => {
      const one = await task("Bulk assign one");
      const two = await task("Bulk assign two");
      const assigned = await post(lead, "/engineering/work/bulk", { ids: [one.id, two.id], assigneeId: workerId, priority: "HIGH" }).expect(201);
      expect(assigned.body.data.failed).toEqual([]);
      const changed = await item(lead, two.id);
      expect(changed).toMatchObject({ priority: "HIGH" });

      const noReason = await post(lead, "/engineering/work/bulk", { ids: [one.id], status: "BLOCKED" }).expect(201);
      expect(noReason.body.data.updated).toEqual([]);
      expect(noReason.body.data.failed[0].message).toContain("why");
      const withReason = await post(lead, "/engineering/work/bulk", { ids: [one.id], status: "BLOCKED", reason: "Waiting for review" }).expect(201);
      expect(withReason.body.data.updated).toEqual([one.id]);
    });

    it("treats tickets outside the caller's departments as missing, and refuses empty or oversized requests", async () => {
      const mine = await task("Bulk scope");
      const result = await post(outsider, "/engineering/work/bulk", { ids: [mine.id], priority: "LOW" }).expect(201);
      expect(result.body.data.updated).toEqual([]);
      expect(result.body.data.failed).toEqual([{ id: mine.id, reference: null, message: "Work item not found." }]);
      expect((await item(lead, mine.id)).priority).toBe("MEDIUM");

      await post(lead, "/engineering/work/bulk", { ids: [mine.id] }).expect(422);
      await post(lead, "/engineering/work/bulk", { ids: [], priority: "LOW" }).expect(422);
      const many = Array.from({ length: 101 }, (_, index) => `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`);
      await post(lead, "/engineering/work/bulk", { ids: many, priority: "LOW" }).expect(422);
    });
  });

  describe("filters", () => {
    it("filters by sprint, blocked, and overdue", async () => {
      const blocked = await task("Filter blocked");
      await patch(lead, `/engineering/work/${blocked.id}`, { version: 1, status: "BLOCKED", reason: "Waiting" }).expect(200);
      const late = await task("Filter late", { dueDate: "2020-01-01" });
      const ids = async (query: string) => ((await get(lead, `/engineering/work?projectId=${projectId}&limit=100&${query}`).expect(200)).body.data as Item[]).map((entry) => entry.id);
      expect(await ids("blocked=true")).toContain(blocked.id);
      expect(await ids("blocked=true")).not.toContain(late.id);
      expect(await ids("overdue=true")).toContain(late.id);
      expect(await ids("overdue=true")).not.toContain(blocked.id);
      expect(await ids("sprintId=none")).toContain(late.id);
      await get(lead, `/engineering/work?projectId=${projectId}&sprintId=nonsense`).expect(422);
    });
  });

  describe("saved views", () => {
    it("keeps views private to their owner", async () => {
      const created = await post(lead, `/engineering/projects/${projectId}/views`, { name: "My blocked work", filters: { quick: ["mine", "blocked"], density: "compact" } }).expect(201);
      expect(created.body.data.filters).toEqual({ quick: ["mine", "blocked"], density: "compact" });
      const mine = await get(lead, `/engineering/projects/${projectId}/views`).expect(200);
      expect(mine.body.data.map((view: { name: string }) => view.name)).toContain("My blocked work");
      const theirs = await get(worker, `/engineering/projects/${projectId}/views`).expect(200);
      expect(theirs.body.data).toEqual([]);

      await patch(worker, `/engineering/views/${created.body.data.id}`, { name: "Stolen" }).expect(404);
      await del(worker, `/engineering/views/${created.body.data.id}`).expect(404);
      await get(outsider, `/engineering/projects/${projectId}/views`).expect(404);

      await patch(lead, `/engineering/views/${created.body.data.id}`, { name: "Renamed", filters: { search: "login" } }).expect(200);
      await post(lead, `/engineering/projects/${projectId}/views`, { name: "Renamed", filters: {} }).expect(409);
      await del(lead, `/engineering/views/${created.body.data.id}`).expect(200);
    });

    it("rejects filters the page does not understand", async () => {
      await post(lead, `/engineering/projects/${projectId}/views`, { name: "Bad", filters: { quick: ["everything"] } }).expect(422);
      await post(lead, `/engineering/projects/${projectId}/views`, { name: "Bad", filters: { sql: "1=1" } }).expect(422);
      await post(lead, `/engineering/projects/${projectId}/views`, { name: "", filters: {} }).expect(422);
    });
  });
});
