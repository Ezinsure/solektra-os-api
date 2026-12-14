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

type Method = "get" | "post" | "patch" | "delete";

interface Probe {
  name: string;
  method: Method;
  path: string;
  body?: object;
}

const PASSWORD = "Engineering1";
const stamp = Date.now().toString().slice(-7);
/** Appears in the name of every Engineering record. It must never reach anyone outside Engineering. */
const marker = `engiso${stamp}`;
const otherMarker = `othiso${stamp}`;
const api = "/api/v1";
const NONE = "00000000-0000-4000-8000-000000000000";

/**
 * Cross-department matrix. Records belong to Engineering. People who work in another department
 * try every route that takes one of those records, as a department administrator, a team lead, and
 * an employee. Each attempt must be refused (403 or 404). Afterwards nothing may have changed, and
 * no list may show the records.
 */
describe("Department isolation matrix (e2e)", () => {
  let app: INestApplication;
  let prisma: PrismaService;
  const server = () => app.getHttpServer() as App;

  let admin: Session;
  let engineeringId: string;
  let otherId: string;
  const foreign: Record<"admin" | "lead" | "employee", Session> = {} as never;
  const ids = {} as Record<string, string>;
  let probes: Probe[] = [];

  async function login(email: string, password: string): Promise<Session> {
    const agent = request.agent(server());
    const csrf = await agent.get(`${api}/auth/csrf`);
    const response = await agent.post(`${api}/auth/login`).set("x-csrf-token", csrf.body.data.csrfToken).send({ email, password }).expect(201);
    return { agent, token: response.body.data.csrfToken, userId: response.body.data.user.id };
  }

  const call = (session: Session, method: Method, path: string, body?: object) => {
    const pending = session.agent[method](`${api}${path}`).set("x-csrf-token", session.token);
    return body ? pending.send(body) : pending;
  };
  const get = (session: Session, path: string) => call(session, "get", path);
  const post = (session: Session, path: string, body: object = {}) => call(session, "post", path, body);
  const patch = (session: Session, path: string, body: object) => call(session, "patch", path, body);

  async function createUser(departmentId: string, label: string, roleKey: string, tag = marker) {
    const email = `${label}-${stamp}@solektra.rw`;
    const created = await post(admin, "/users", {
      email,
      firstName: `${tag}${label}`,
      lastName: "Isolation",
      password: PASSWORD,
      departmentIds: [departmentId],
      teamIds: [],
      roles: [{ roleKey, departmentId }],
    }).expect(201);
    return { email, id: created.body.data.id as string };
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
    prisma = app.get(PrismaService);

    admin = await login("admin@solektra.rw", "SolektraAdmin1");
    const departments = await get(admin, "/departments").expect(200);
    engineeringId = departments.body.data.find((department: { code: string }) => department.code === "ENG").id;
    otherId = (await post(admin, "/departments", { name: `${otherMarker} Other`, code: `IS${stamp}` }).expect(201)).body.data.id;

    // People of the other department.
    const otherAdmin = await createUser(otherId, "otheradmin", "department_admin", otherMarker);
    const otherLead = await createUser(otherId, "otherlead", "team_lead", otherMarker);
    const otherEmployee = await createUser(otherId, "otheremployee", "employee", otherMarker);
    foreign.admin = await login(otherAdmin.email, PASSWORD);
    foreign.lead = await login(otherLead.email, PASSWORD);
    foreign.employee = await login(otherEmployee.email, PASSWORD);

    // Records of Engineering.
    const engUser = await createUser(engineeringId, "engperson", "employee");
    ids.engUser = engUser.id;
    ids.team = (await post(admin, "/teams", { departmentId: engineeringId, name: `${marker} team`, leaderId: null }).expect(201)).body.data.id;
    ids.project = (await post(admin, "/engineering/projects", { departmentId: engineeringId, key: `IS${stamp.slice(-4)}`, name: `${marker} project`, ownerId: admin.userId }).expect(201)).body.data.id;
    await patch(admin, `/engineering/projects/${ids.project}`, { status: "ACTIVE" }).expect(200);
    const ticket = (await post(admin, "/engineering/work", { projectId: ids.project, kind: "TASK", title: `${marker} ticket` }).expect(201)).body.data;
    ids.ticket = ticket.id;
    ids.ticketVersion = String(ticket.version);
    ids.other = (await post(admin, "/engineering/work", { projectId: ids.project, kind: "TASK", title: `${marker} second` }).expect(201)).body.data.id;
    const sprint = (await post(admin, `/engineering/projects/${ids.project}/sprints`, { name: `${marker} sprint` }).expect(201)).body.data;
    ids.sprint = sprint.id;
    ids.sprintVersion = String(sprint.version);
    ids.view = (await post(admin, `/engineering/projects/${ids.project}/views`, { name: `${marker} view`, filters: {} }).expect(201)).body.data.id;
    const types = await get(admin, "/meetings/types").expect(200);
    ids.meeting = (
      await post(admin, "/meetings", { departmentId: engineeringId, typeId: types.body.data[0].id, title: `${marker} meeting`, startsAt: "2026-12-20T08:00:00.000Z" }).expect(201)
    ).body.data.id;
    ids.agenda = (await post(admin, `/meetings/${ids.meeting}/agenda`, { title: `${marker} agenda` }).expect(201)).body.data.id;
    ids.decision = (await post(admin, `/meetings/${ids.meeting}/decisions`, { title: `${marker} decision` }).expect(201)).body.data.id;
    const section = (await post(admin, `/meetings/${ids.meeting}/summary/sections`, { title: `${marker} section` }).expect(201)).body.data;
    ids.section = section.id;
    ids.sectionVersion = String(section.version);
    const point = (
      await post(admin, `/meetings/summary/sections/${ids.section}/points`, { content: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: `${marker} point` }] }] } }).expect(201)
    ).body.data;
    ids.point = point.id;
    ids.pointVersion = String(point.version);
    ids.file = (
      await admin.agent
        .post(`${api}/workspace/files`)
        .set("x-csrf-token", admin.token)
        .field("departmentId", engineeringId)
        .attach("file", Buffer.from(`${marker} file`), { filename: `${marker}.txt`, contentType: "text/plain" })
        .expect(201)
    ).body.data.id;

    probes = [
      // Organization and people
      { name: "read an Engineering user", method: "get", path: `/users/${ids.engUser}` },
      { name: "edit an Engineering user", method: "patch", path: `/users/${ids.engUser}`, body: { email: `x-${stamp}@solektra.rw`, firstName: "Hacked", lastName: "User", departmentIds: [engineeringId], teamIds: [], roles: [] } },
      { name: "deactivate an Engineering user", method: "post", path: `/users/${ids.engUser}/deactivate` },
      { name: "delete an Engineering user", method: "delete", path: `/users/${ids.engUser}` },
      { name: "create a user in Engineering", method: "post", path: "/users", body: { email: `intruder-${stamp}@solektra.rw`, firstName: "In", lastName: "Truder", password: PASSWORD, departmentIds: [engineeringId], teamIds: [], roles: [{ roleKey: "department_admin", departmentId: engineeringId }] } },
      { name: "read an Engineering team", method: "get", path: `/teams/${ids.team}` },
      { name: "rename an Engineering team", method: "patch", path: `/teams/${ids.team}`, body: { name: "Hacked" } },
      { name: "add a team member", method: "post", path: `/teams/${ids.team}/members`, body: { userId: ids.engUser } },
      { name: "remove a team member", method: "delete", path: `/teams/${ids.team}/members/${ids.engUser}` },
      { name: "delete an Engineering team", method: "delete", path: `/teams/${ids.team}` },
      { name: "create a team in Engineering", method: "post", path: "/teams", body: { departmentId: engineeringId, name: `${marker} intruder` } },
      { name: "list people available for an Engineering meeting", method: "get", path: `/meetings/people?departmentId=${engineeringId}` },
      // Engineering projects
      { name: "read a project", method: "get", path: `/engineering/projects/${ids.project}` },
      { name: "edit a project", method: "patch", path: `/engineering/projects/${ids.project}`, body: { name: "Hacked" } },
      { name: "add a project member", method: "post", path: `/engineering/projects/${ids.project}/members`, body: { userId: ids.engUser } },
      { name: "remove a project member", method: "delete", path: `/engineering/projects/${ids.project}/members/${ids.engUser}` },
      { name: "list assignable people", method: "get", path: `/engineering/projects/${ids.project}/assignable` },
      { name: "set project health", method: "patch", path: `/reporting/projects/${ids.project}/health`, body: { health: "AT_RISK", note: "x" } },
      { name: "create a project in Engineering", method: "post", path: "/engineering/projects", body: { departmentId: engineeringId, key: `XX${stamp.slice(-4)}`, name: "Intruder", ownerId: ids.engUser } },
      // Tickets
      { name: "read a ticket", method: "get", path: `/engineering/work/${ids.ticket}` },
      { name: "read ticket history", method: "get", path: `/engineering/work/${ids.ticket}/history` },
      { name: "read ticket comments", method: "get", path: `/engineering/work/${ids.ticket}/comments` },
      { name: "edit a ticket", method: "patch", path: `/engineering/work/${ids.ticket}`, body: { title: "Hacked", version: Number(ids.ticketVersion) } },
      { name: "comment on a ticket", method: "post", path: `/engineering/work/${ids.ticket}/comments`, body: { body: "Hello" } },
      { name: "link a dependency", method: "post", path: `/engineering/work/${ids.ticket}/dependencies`, body: { dependsOnId: ids.other } },
      { name: "create a ticket in an Engineering project", method: "post", path: "/engineering/work", body: { projectId: ids.project, kind: "TASK", title: "Intruder" } },
      { name: "reorder a ticket", method: "post", path: `/engineering/work/${ids.ticket}/rank`, body: { beforeId: ids.other } },
      { name: "change tickets in bulk", method: "post", path: "/engineering/work/bulk", body: { ids: [ids.ticket], priority: "LOW" } },
      // Planning
      { name: "read the board", method: "get", path: `/engineering/projects/${ids.project}/board` },
      { name: "read the plan", method: "get", path: `/engineering/projects/${ids.project}/planning` },
      { name: "create a sprint", method: "post", path: `/engineering/projects/${ids.project}/sprints`, body: { name: "Intruder" } },
      { name: "edit a sprint", method: "patch", path: `/engineering/sprints/${ids.sprint}`, body: { name: "Hacked", version: Number(ids.sprintVersion) } },
      { name: "start a sprint", method: "post", path: `/engineering/sprints/${ids.sprint}/start`, body: { version: Number(ids.sprintVersion) } },
      { name: "complete a sprint", method: "post", path: `/engineering/sprints/${ids.sprint}/complete`, body: { version: Number(ids.sprintVersion) } },
      { name: "delete a sprint", method: "delete", path: `/engineering/sprints/${ids.sprint}` },
      { name: "list saved views", method: "get", path: `/engineering/projects/${ids.project}/views` },
      { name: "create a saved view", method: "post", path: `/engineering/projects/${ids.project}/views`, body: { name: "Intruder", filters: {} } },
      { name: "edit a saved view", method: "patch", path: `/engineering/views/${ids.view}`, body: { name: "Hacked" } },
      { name: "delete a saved view", method: "delete", path: `/engineering/views/${ids.view}` },
      // Insight
      { name: "read a project overview", method: "get", path: `/reporting/projects/${ids.project}/overview` },
      { name: "read a team's workload", method: "get", path: `/reporting/teams/${ids.team}` },
      { name: "read a person's delivery insight", method: "get", path: `/reporting/people/${ids.engUser}` },
      { name: "list Engineering people for a period", method: "get", path: `/reporting/people?departmentId=${engineeringId}` },
      { name: "list an Engineering team's people for a period", method: "get", path: `/reporting/people?teamId=${ids.team}` },
      // Meetings
      { name: "read a meeting", method: "get", path: `/meetings/${ids.meeting}` },
      { name: "edit a meeting", method: "patch", path: `/meetings/${ids.meeting}`, body: { title: "Hacked" } },
      { name: "add a participant", method: "post", path: `/meetings/${ids.meeting}/participants`, body: { userId: ids.engUser } },
      { name: "remove a participant", method: "delete", path: `/meetings/${ids.meeting}/participants/${ids.engUser}` },
      { name: "add an agenda item", method: "post", path: `/meetings/${ids.meeting}/agenda`, body: { title: "Intruder" } },
      { name: "edit an agenda item", method: "patch", path: `/meetings/${ids.meeting}/agenda/${ids.agenda}`, body: { title: "Hacked" } },
      { name: "delete an agenda item", method: "delete", path: `/meetings/${ids.meeting}/agenda/${ids.agenda}` },
      { name: "add a decision", method: "post", path: `/meetings/${ids.meeting}/decisions`, body: { title: "Intruder" } },
      { name: "edit a decision", method: "patch", path: `/meetings/${ids.meeting}/decisions/${ids.decision}`, body: { title: "Hacked" } },
      { name: "delete a decision", method: "delete", path: `/meetings/${ids.meeting}/decisions/${ids.decision}` },
      // Meeting summary
      { name: "read a summary", method: "get", path: `/meetings/${ids.meeting}/summary` },
      { name: "read a summary version", method: "get", path: `/meetings/${ids.meeting}/summary/version` },
      { name: "add a summary section", method: "post", path: `/meetings/${ids.meeting}/summary/sections`, body: { title: "Intruder" } },
      { name: "edit a summary section", method: "patch", path: `/meetings/summary/sections/${ids.section}`, body: { title: "Hacked", version: Number(ids.sectionVersion) } },
      { name: "delete a summary section", method: "delete", path: `/meetings/summary/sections/${ids.section}` },
      { name: "add a summary point", method: "post", path: `/meetings/summary/sections/${ids.section}/points`, body: { content: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Intruder" }] }] } } },
      { name: "edit a summary point", method: "patch", path: `/meetings/summary/points/${ids.point}`, body: { version: Number(ids.pointVersion), content: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Hacked" }] }] } } },
      { name: "delete a summary point", method: "delete", path: `/meetings/summary/points/${ids.point}` },
      { name: "read point revisions", method: "get", path: `/meetings/summary/points/${ids.point}/revisions` },
      { name: "make a ticket from a point", method: "post", path: `/meetings/summary/points/${ids.point}/tickets`, body: { projectId: ids.project } },
      // Files
      { name: "download a file", method: "get", path: `/workspace/files/${ids.file}` },
    ];
  });

  afterAll(async () => {
    if (prisma) await prisma.$executeRaw`DELETE FROM rate_limit_counters`;
    if (app) await app.close();
  });

  for (const role of ["admin", "lead", "employee"] as const) {
    it(`refuses every attempt by a ${role} of another department`, async () => {
      const failures: string[] = [];
      for (const probe of probes) {
        const response = await call(foreign[role], probe.method, probe.path, probe.body);
        // A bulk change answers per ticket. For tickets the caller cannot see, it must report each as not found and change none.
        const bulkRefusal = probe.path === "/engineering/work/bulk" && response.status === 201 && response.body.data.updated.length === 0 && response.body.data.failed.length === 1 && response.body.data.failed[0].message === "Work item not found.";
        if (response.status !== 403 && response.status !== 404 && !bulkRefusal) {
          failures.push(`${probe.name}: ${probe.method.toUpperCase()} ${probe.path} answered ${response.status}`);
        }
      }
      expect(failures).toEqual([]);
    });
  }

  it("refuses an unauthenticated caller on every route", async () => {
    const failures: string[] = [];
    for (const probe of probes) {
      const response = await request(server())[probe.method](`${api}${probe.path}`).send(probe.body ?? {});
      // Without a session the CSRF check answers first for changes, and the sign-in check for reads.
      if (response.status !== 401 && response.status !== 403) failures.push(`${probe.name}: answered ${response.status}`);
    }
    expect(failures).toEqual([]);
  });

  it("changed nothing", async () => {
    const project = (await get(admin, `/engineering/projects/${ids.project}`).expect(200)).body.data;
    expect(project.name).toBe(`${marker} project`);
    const ticket = (await get(admin, `/engineering/work/${ids.ticket}`).expect(200)).body.data;
    expect(ticket.title).toBe(`${marker} ticket`);
    expect(String(ticket.version)).toBe(ids.ticketVersion);
    const teams = (await get(admin, `/teams?departmentId=${engineeringId}`).expect(200)).body.data as Array<{ id: string; name: string }>;
    expect(teams.find((team) => team.id === ids.team)?.name).toBe(`${marker} team`);
    const user = (await get(admin, `/users/${ids.engUser}`).expect(200)).body.data;
    expect(user.status).toBe("ACTIVE");
    expect(user.firstName).toBe(`${marker}engperson`);
    const meeting = (await get(admin, `/meetings/${ids.meeting}`).expect(200)).body.data;
    expect(meeting.title).toBe(`${marker} meeting`);
    const sprint = await prisma.sprint.findUniqueOrThrow({ where: { id: ids.sprint } });
    expect(sprint.name).toBe(`${marker} sprint`);
    expect(sprint.status).toBe("PLANNED");
    expect(await prisma.savedView.count({ where: { id: ids.view } })).toBe(1);
    expect(await prisma.workItem.count({ where: { projectId: ids.project } })).toBe(2);
    expect(await prisma.comment.count({ where: { workItemId: ids.ticket } })).toBe(0);
    expect(await prisma.projectMember.count({ where: { projectId: ids.project, userId: ids.engUser } })).toBe(0);
    expect(await prisma.teamMembership.count({ where: { teamId: ids.team, userId: ids.engUser } })).toBe(0);
    expect(await prisma.team.count({ where: { departmentId: engineeringId, name: { contains: "intruder" } } })).toBe(0);
    expect(await prisma.user.count({ where: { email: { startsWith: "intruder-" } } })).toBe(0);
    expect(await prisma.sprint.count({ where: { projectId: ids.project } })).toBe(1);
    expect(await prisma.summarySection.count({ where: { meetingId: ids.meeting } })).toBe(1);
    expect(await prisma.storedFile.count({ where: { id: ids.file } })).toBe(1);
  });

  describe("lists", () => {
    const lists = () => [
      "/engineering/projects",
      `/engineering/projects?search=${marker}`,
      `/engineering/work?search=${marker}`,
      `/meetings?search=${marker}`,
      `/engineering/work?projectId=${ids.project}`,
      `/teams?departmentId=${engineeringId}`,
      `/audit?departmentId=${engineeringId}`,
      `/meetings?departmentId=${engineeringId}`,
      "/engineering/projects/options",
      "/engineering/work",
      "/meetings",
      "/users",
      `/users?search=${marker}`,
      "/teams",
      "/departments",
      "/audit?limit=100",
      "/reporting/portfolio",
      "/reporting/management",
      `/workspace/search?q=${marker}`,
      "/workspace/files",
      "/workspace/activity",
      "/notifications",
      "/reporting/personal",
    ];

    it("show Engineering records to an Engineering administrator, as a control", async () => {
      for (const path of [`/engineering/projects?search=${marker}`, `/engineering/work?search=${marker}`, `/meetings?search=${marker}`, `/users?search=${marker}`, `/workspace/search?q=${marker}`, "/workspace/files", "/teams", "/audit?limit=100"]) {
        const response = await get(admin, path).expect(200);
        expect(JSON.stringify(response.body).toLowerCase()).toContain(marker);
      }
    });

    for (const role of ["admin", "lead", "employee"] as const) {
      it(`hide Engineering records from a ${role} of another department`, async () => {
        const leaks: string[] = [];
        for (const path of lists()) {
          const response = await get(foreign[role], path);
          if (![200, 403, 404].includes(response.status)) {
            leaks.push(`${path} answered ${response.status}`);
            continue;
          }
          const text = JSON.stringify(response.body).toLowerCase();
          if (text.includes(marker)) leaks.push(`${path} shows Engineering records`);
        }
        expect(leaks).toEqual([]);
      });
    }

    it("keeps another department's records out of Engineering's lists too", async () => {
      const own = await post(foreign.admin, "/engineering/projects", { departmentId: otherId, key: `OW${stamp.slice(-4)}`, name: `${otherMarker} own project`, ownerId: foreign.admin.userId });
      expect([201, 403]).toContain(own.status);
      const engineer = await login(`engperson-${stamp}@solektra.rw`, PASSWORD);
      for (const path of [`/engineering/projects?search=${otherMarker}`, `/users?search=${otherMarker}`, `/workspace/search?q=${otherMarker}`, "/departments"]) {
        const response = await get(engineer, path);
        expect([200, 403]).toContain(response.status);
        expect(JSON.stringify(response.body).toLowerCase()).not.toContain(otherMarker);
      }
    });
  });
  it("answers an unknown record the same way as a record in another department", async () => {
    for (const path of [`/engineering/work/${NONE}`, `/engineering/projects/${NONE}`, `/meetings/${NONE}`, `/workspace/files/${NONE}`]) {
      const missing = await get(foreign.admin, path);
      expect(missing.status).toBe(404);
    }
    const real = await get(foreign.admin, `/engineering/work/${ids.ticket}`);
    const none = await get(foreign.admin, `/engineering/work/${NONE}`);
    expect(real.status).toBe(none.status);
    expect(real.body.message).toBe(none.body.message);
  });
});
