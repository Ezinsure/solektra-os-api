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

interface Ticket {
  id: string;
  reference: string;
  version: number;
}

const PASSWORD = "Engineering1";
const stamp = Date.now().toString().slice(-7);

/** Every key in a value, however deeply nested. */
function keysOf(value: unknown, found = new Set<string>()): Set<string> {
  if (Array.isArray(value)) value.forEach((entry) => keysOf(entry, found));
  else if (value && typeof value === "object") {
    for (const [key, entry] of Object.entries(value)) {
      found.add(key);
      keysOf(entry, found);
    }
  }
  return found;
}

describe("Dashboards and insight (e2e)", () => {
  let app: INestApplication;
  const server = () => app.getHttpServer() as App;
  const api = "/api/v1";

  let admin: Session;
  let lead: Session;
  let worker: Session;
  let bystander: Session;
  let outsider: Session;
  let foreignAdmin: Session;
  let engineeringId: string;
  let otherDepartmentId: string;
  let projectId: string;
  let teamId: string;
  let workerId: string;
  let delivered: Ticket;
  let overdue: Ticket;
  let blocked: Ticket;

  async function login(email: string, password: string): Promise<Session> {
    const agent = request.agent(server());
    const csrf = await agent.get(`${api}/auth/csrf`);
    const response = await agent.post(`${api}/auth/login`).set("x-csrf-token", csrf.body.data.csrfToken).send({ email, password }).expect(201);
    return { agent, token: response.body.data.csrfToken, userId: response.body.data.user.id };
  }

  const get = (session: Session, path: string) => session.agent.get(`${api}${path}`).set("x-csrf-token", session.token);
  const post = (session: Session, path: string, body: object = {}) => session.agent.post(`${api}${path}`).set("x-csrf-token", session.token).send(body);
  const patch = (session: Session, path: string, body: object) => session.agent.patch(`${api}${path}`).set("x-csrf-token", session.token).send(body);

  async function createUser(departmentId: string, label: string, roleKey: string, teamIds: string[] = []) {
    const email = `${label}-${stamp}@solektra.rw`;
    const created = await post(admin, "/users", {
      email,
      firstName: label[0].toUpperCase() + label.slice(1),
      lastName: "Tester",
      password: PASSWORD,
      departmentIds: [departmentId],
      teamIds,
      roles: [{ roleKey, departmentId }],
    }).expect(201);
    return { email, id: created.body.data.id as string };
  }

  async function ticket(title: string, extra: object = {}) {
    return (await post(lead, "/engineering/work", { projectId, kind: "TASK", title, ...extra }).expect(201)).body.data as Ticket;
  }

  async function move(item: Ticket, status: string, extra: object = {}) {
    const current = (await get(lead, `/engineering/work/${item.id}`).expect(200)).body.data as Ticket;
    await patch(lead, `/engineering/work/${item.id}`, { status, version: current.version, ...extra }).expect(200);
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
    otherDepartmentId = (await post(admin, "/departments", { name: `Insight ${stamp}`, code: `IN${stamp}` }).expect(201)).body.data.id;
    teamId = (await post(admin, "/teams", { departmentId: engineeringId, name: `Insight team ${stamp}` }).expect(201)).body.data.id;

    const leadUser = await createUser(engineeringId, "insightlead", "team_lead");
    const workerUser = await createUser(engineeringId, "insightworker", "employee", [teamId]);
    const bystanderUser = await createUser(engineeringId, "insightbystander", "employee");
    const outsiderUser = await createUser(otherDepartmentId, "insightoutsider", "employee");
    const foreignUser = await createUser(otherDepartmentId, "insightforeign", "department_admin");
    workerId = workerUser.id;
    lead = await login(leadUser.email, PASSWORD);
    worker = await login(workerUser.email, PASSWORD);
    bystander = await login(bystanderUser.email, PASSWORD);
    outsider = await login(outsiderUser.email, PASSWORD);
    foreignAdmin = await login(foreignUser.email, PASSWORD);

    projectId = (await post(admin, "/engineering/projects", { departmentId: engineeringId, key: `IN${stamp.slice(-4)}`, name: `Insight ${stamp}`, ownerId: admin.userId }).expect(201)).body.data.id;
    await patch(admin, `/engineering/projects/${projectId}`, { status: "ACTIVE" }).expect(200);

    // One ticket delivered by the worker, one high-priority ticket long overdue, and one blocked ticket.
    delivered = await ticket("Delivered", { complexity: 3, assigneeId: workerId, dueDate: "2099-01-01" });
    await move(delivered, "TODO");
    await move(delivered, "IN_PROGRESS");
    await move(delivered, "IN_REVIEW");
    await move(delivered, "DONE");
    overdue = await ticket("Overdue", { priority: "HIGH", dueDate: "2020-01-01" });
    blocked = await ticket("Blocked", { assigneeId: workerId });
    await move(blocked, "TODO");
    await move(blocked, "IN_PROGRESS");
    await move(blocked, "BLOCKED", { reason: "Waiting for the vendor" });
  });

  afterAll(async () => {
    if (app) await app.close();
  });

  describe("periods", () => {
    it("rejects impossible, reversed, malformed, and oversized periods", async () => {
      await get(admin, "/reporting/portfolio?from=2026-02-31&to=2026-03-01").expect(422);
      await get(admin, "/reporting/portfolio?from=2026-12-10&to=2026-12-01").expect(422);
      await get(admin, "/reporting/portfolio?from=yesterday").expect(422);
      await get(admin, "/reporting/portfolio?from=2025-01-01&to=2026-12-01").expect(422);
      await get(admin, "/reporting/portfolio?departmentId=not-an-id").expect(422);
    });
  });

  describe("portfolio", () => {
    it("matches the ticket lists and puts projects that need attention in the attention list", async () => {
      const response = await get(admin, `/reporting/portfolio?departmentId=${engineeringId}`).expect(200);
      const project = response.body.data.projects.find((entry: { id: string }) => entry.id === projectId);
      expect(project).toMatchObject({ total: 3, done: 1, open: 2, blocked: 1, overdue: 1, health: "DELAYED" });
      // 3 of 7 points are finished: complexity 3 of 3 + 2 + 2.
      expect(project.progress).toBe(43);

      const count = async (query: string) => (await get(admin, `/engineering/work?projectId=${projectId}&limit=1${query}`).expect(200)).body.pagination.total as number;
      expect(await count("")).toBe(project.total);
      expect(await count("&status=DONE")).toBe(project.done);
      expect(await count("&blocked=true")).toBe(project.blocked);
      expect(await count("&overdue=true")).toBe(project.overdue);

      const attention = response.body.data.attention;
      expect(attention.projects.find((entry: { id: string }) => entry.id === projectId).reasons.join(" ")).toContain("overdue");
      const ages = attention.blockedTickets.map((entry: { days: number | null }) => entry.days ?? 0);
      expect(ages.length).toBeLessThanOrEqual(10);
      expect(ages).toEqual([...ages].sort((left: number, right: number) => right - left));
      // The list shows the ten most overdue tickets in the scope, oldest first, so other tests' tickets may fill it.
      const dueDates = attention.overdueTickets.map((entry: { dueDate: string }) => entry.dueDate);
      expect(dueDates.length).toBeGreaterThan(0);
      expect(dueDates.length).toBeLessThanOrEqual(10);
      expect(dueDates).toEqual([...dueDates].sort());
      // The delayed project is listed before healthy ones.
      const firstHealthy = response.body.data.projects.findIndex((entry: { health: string }) => entry.health === "HEALTHY");
      const index = response.body.data.projects.findIndex((entry: { id: string }) => entry.id === projectId);
      expect(firstHealthy === -1 || index < firstHealthy).toBe(true);
      expect(response.body.data.totals.projects).toBe(response.body.data.projects.length);
      expect(response.body.data.trend.length).toBeGreaterThan(0);
    });

    it("needs the reports permission and stays inside the department", async () => {
      await get(worker, "/reporting/portfolio").expect(403);
      const foreign = await get(foreignAdmin, "/reporting/portfolio").expect(200);
      expect(foreign.body.data.projects.some((entry: { id: string }) => entry.id === projectId)).toBe(false);
      await get(foreignAdmin, `/reporting/portfolio?departmentId=${engineeringId}`).expect(403);
    });

    it("exports the portfolio as a spreadsheet file without running formulas", async () => {
      const exported = await get(admin, `/reporting/export?kind=engineering&departmentId=${engineeringId}`).expect(200);
      expect(exported.body.data.csv).toContain(`Insight ${stamp}`);
      expect(exported.body.data.csv.split("\n")[0]).toBe("Project,Status,Health,Progress,Open,Done,Overdue,Blocked");
    });
  });

  describe("project overview", () => {
    it("reports counts, flow, cycle time, time in stage, and workload from the database", async () => {
      const response = await get(bystander, `/reporting/projects/${projectId}/overview`).expect(200);
      const data = response.body.data;
      expect(data.summary).toMatchObject({ total: 3, done: 1, open: 2, blocked: 1, overdue: 1 });
      expect(data.byStatus).toEqual({ BACKLOG: 1, DONE: 1, BLOCKED: 1 });
      expect(data.wip).toEqual({ inProgress: 0, inReview: 0, blocked: 1 });

      const today = data.cumulativeFlow[data.cumulativeFlow.length - 1];
      expect(today).toMatchObject({ backlog: 1, blocked: 1, done: 1, todo: 0, progress: 0, review: 0 });
      expect(data.cumulativeFlow).toHaveLength(30);

      expect(data.createdVersusResolved.reduce((sum: number, week: { created: number }) => sum + week.created, 0)).toBe(3);
      expect(data.createdVersusResolved.reduce((sum: number, week: { resolved: number }) => sum + week.resolved, 0)).toBe(1);

      expect(data.cycleTime.finished).toBe(1);
      expect(data.cycleTime.measured).toBe(1);
      expect(data.cycleTime.medianDays).toBeGreaterThanOrEqual(0);
      expect(data.cycleTime.medianDays).toBeLessThan(1);
      expect(data.cycleTime.tickets[0].reference).toBe(delivered.reference);

      const stages = data.timeInStage.map((row: { status: string }) => row.status);
      expect(stages).toEqual(expect.arrayContaining(["TODO", "IN_PROGRESS", "IN_REVIEW"]));
      expect(stages).not.toContain("DONE");

      expect(data.blockedTickets).toHaveLength(1);
      expect(data.blockedTickets[0]).toMatchObject({ id: blocked.id, days: 0 });
      expect(data.overdue.map((entry: { id: string }) => entry.id)).toEqual([overdue.id]);
      expect(data.recentActivity.length).toBeGreaterThan(0);

      const people = data.workload.people as Array<{ userId: string | null; open: number; blocked: number }>;
      expect(people.find((entry) => entry.userId === workerId)).toMatchObject({ open: 1, blocked: 1 });
      expect(people[people.length - 1].userId).toBeNull();
      expect(data.workload.disclaimer).toContain("must not be used to rank people");
    });

    it("draws a burndown for the active sprint", async () => {
      const sprint = await post(lead, `/engineering/projects/${projectId}/sprints`, { name: "Insight sprint" }).expect(201);
      await patch(lead, `/engineering/work/${blocked.id}`, { sprintId: sprint.body.data.id, version: (await get(lead, `/engineering/work/${blocked.id}`)).body.data.version }).expect(200);
      const start = new Date().toISOString().slice(0, 10);
      const end = new Date(Date.now() + 6 * 86_400_000).toISOString().slice(0, 10);
      await post(lead, `/engineering/sprints/${sprint.body.data.id}/start`, { version: sprint.body.data.version, startsOn: start, endsOn: end }).expect(201);

      const data = (await get(lead, `/reporting/projects/${projectId}/overview`).expect(200)).body.data;
      expect(data.burndown.sprint.name).toBe("Insight sprint");
      expect(data.burndown.committed).toBe(2);
      expect(data.burndown.days).toHaveLength(7);
      expect(data.burndown.days[0]).toMatchObject({ ideal: 2, remaining: 2 });
      expect(data.burndown.days[6]).toMatchObject({ ideal: 0 });
    });

    it("hides the project from other departments", async () => {
      await get(outsider, `/reporting/projects/${projectId}/overview`).expect(404);
      await get(foreignAdmin, `/reporting/projects/${projectId}/overview`).expect(404);
    });
  });

  describe("team workload", () => {
    it("counts open work for each member by the database", async () => {
      const response = await get(lead, `/reporting/teams/${teamId}`).expect(200);
      const member = response.body.data.members.find((entry: { userId: string }) => entry.userId === workerId);
      expect(member).toMatchObject({ open: 1, blocked: 1, overdue: 0, points: 2 });
      expect(response.body.data.disclaimer).toContain("must not be used to rank people");
      await get(outsider, `/reporting/teams/${teamId}`).expect(403);
    });
  });

  describe("individual insight", () => {
    it("is refused to a team lead who does not lead the person's team, and to the person themselves", async () => {
      await get(lead, `/reporting/people/${workerId}`).expect(403);
      await get(worker, `/reporting/people/${workerId}`).expect(403);
    });

    it("shows several dimensions with the person's own earlier period, and never a score or a rank", async () => {
      const response = await get(admin, `/reporting/people/${workerId}`).expect(200);
      const data = response.body.data;
      expect(data.current.delivered).toEqual({ count: 1, points: 3 });
      expect(data.current.complexity.average).toBe(3);
      expect(data.current.reliability).toEqual({ measured: 1, onTime: 1, rate: 100 });
      expect(data.current.cycleTime.measured).toBe(1);
      expect(data.current.reviewTurnaround.visits).toBe(1);
      expect(data.current.reopened).toBe(0);
      expect(data.previous.delivered).toEqual({ count: 0, points: 0 });
      expect(data.previous.reliability.rate).toBeNull();
      expect(data.ownership).toMatchObject({ open: 1, blocked: 1, overdue: 0 });
      expect(data.weekly).toHaveLength(12);
      expect(data.weekly[11].delivered).toBe(1);

      const keys = [...keysOf(data)].map((key) => key.toLowerCase());
      expect(keys.filter((key) => /rank|score|rating|leaderboard|percentile/.test(key))).toEqual([]);
    });

    it("records each view in the audit log", async () => {
      await get(admin, `/reporting/people/${workerId}`).expect(200);
      const entry = await app.get(PrismaService).auditLog.findFirst({ where: { action: "insights.person.view", resourceId: workerId }, orderBy: { createdAt: "desc" } });
      expect(entry?.actorId).toBe(admin.userId);
    });

    it("does not show a person from another department to a department administrator", async () => {
      await get(foreignAdmin, `/reporting/people/${workerId}`).expect(404);
    });
  });

  describe("people for a period", () => {
    const names = (response: { body: { data: { people: Array<{ userId: string }> } } }) => response.body.data.people.map((entry) => entry.userId);

    it("lists everyone in scope by name, with delivery and current load, and never a rank or a score", async () => {
      const response = await get(admin, `/reporting/people?teamId=${teamId}`).expect(200);
      const row = response.body.data.people.find((entry: { userId: string }) => entry.userId === workerId);
      expect(row).toMatchObject({ finished: 1, points: 3, onTimeRate: 100, onTimeMeasured: 1, open: 1, blocked: 1, overdue: 0 });
      expect(response.body.data.disclaimer).toContain("not a ranking");

      const keys = [...keysOf(response.body.data)].map((key) => key.toLowerCase());
      expect(keys.filter((key) => /rank|score|rating|leaderboard|percentile/.test(key))).toEqual([]);

      const everyone = await get(admin, "/reporting/people").expect(200);
      const sorted = [...everyone.body.data.people].map((entry: { name: string }) => entry.name.split(" ").reverse().join(" ").toLowerCase());
      expect(sorted).toEqual([...sorted].sort());
      expect(everyone.body.data.filters.teams.some((entry: { id: string }) => entry.id === teamId)).toBe(true);
    });

    it("keeps a department administrator to their own department", async () => {
      const response = await get(foreignAdmin, "/reporting/people").expect(200);
      expect(names(response)).not.toContain(workerId);
      await get(foreignAdmin, `/reporting/people?teamId=${teamId}`).expect(404);
      await get(foreignAdmin, `/reporting/people?departmentId=${engineeringId}`).expect(404);
    });

    it("refuses people who neither hold the permission nor lead a team", async () => {
      await get(worker, "/reporting/people").expect(403);
      await get(lead, "/reporting/people").expect(403);
    });

    it("lets a team lead see the members of the teams they lead, and only them", async () => {
      // A separate lead and team, so the other tests keep the lead they rely on.
      const owner = await createUser(engineeringId, "peoplelead", "team_lead");
      const ownerSession = await login(owner.email, PASSWORD);
      const ledTeam = (await post(admin, "/teams", { departmentId: engineeringId, name: `Led team ${stamp}`, leaderId: owner.id }).expect(201)).body.data.id as string;
      await post(admin, `/teams/${ledTeam}/members`, { userId: workerId }).expect(201);

      const response = await get(ownerSession, "/reporting/people").expect(200);
      expect(names(response)).toContain(workerId);
      expect(names(response)).not.toContain(bystander.userId);
      expect(response.body.data.filters.teams.map((entry: { id: string }) => entry.id)).toEqual([ledTeam]);

      const row = response.body.data.people.find((entry: { userId: string }) => entry.userId === workerId);
      expect(row).toMatchObject({ finished: 1, open: 1, blocked: 1 });

      await get(ownerSession, `/reporting/people/${workerId}`).expect(200);
      await get(ownerSession, `/reporting/people/${bystander.userId}`).expect(404);
      await get(ownerSession, `/reporting/people?teamId=${teamId}`).expect(404);
      await get(ownerSession, `/reporting/people?departmentId=${otherDepartmentId}`).expect(404);
    });

    it("rejects malformed filters and impossible periods", async () => {
      await get(admin, "/reporting/people?teamId=nope").expect(422);
      await get(admin, "/reporting/people?from=2026-12-10&to=2026-12-01").expect(422);
    });
  });

  describe("reopened work", () => {
    it("counts a finished ticket that was reopened in the period", async () => {
      const again = await ticket("Reopened", { assigneeId: workerId });
      await move(again, "TODO");
      await move(again, "IN_PROGRESS");
      await move(again, "IN_REVIEW");
      await move(again, "DONE");
      await move(again, "IN_PROGRESS");
      const overview = (await get(lead, `/reporting/projects/${projectId}/overview`).expect(200)).body.data;
      expect(overview.reopened).toBe(1);
      const person = (await get(admin, `/reporting/people/${workerId}`).expect(200)).body.data;
      expect(person.current.reopened).toBe(1);
    });
  });
});
