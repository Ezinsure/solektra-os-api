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

const PASSWORD = "Engineering1";
const stamp = Date.now().toString().slice(-7);
const doc = (...paragraphs: string[]) => ({
  type: "doc",
  content: paragraphs.map((text) => ({ type: "paragraph", content: [{ type: "text", text }] })),
});

describe("Meeting summary (e2e)", () => {
  let app: INestApplication;
  const server = () => app.getHttpServer() as App;
  const api = "/api/v1";

  let admin: Session;
  let lead: Session;
  let author: Session;
  let other: Session;
  let outsider: Session;
  let engineeringId: string;
  let salesId: string;
  let meetingId: string;
  let projectId: string;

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

  async function section(session: Session, title = "Discussion") {
    return (await post(session, `/meetings/${meetingId}/summary/sections`, { title }).expect(201)).body.data as { id: string; version: number; position: number };
  }

  async function point(session: Session, sectionId: string, text = "A point", kind?: string) {
    return (await post(session, `/meetings/summary/sections/${sectionId}/points`, { content: doc(text), ...(kind ? { kind } : {}) }).expect(201)).body.data as { id: string; version: number };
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
    salesId = (await post(admin, "/departments", { name: `Sum ${stamp}`, code: `SU${stamp}` }).expect(201)).body.data.id;

    const leadUser = await createUser(engineeringId, "sumlead", "team_lead");
    const authorUser = await createUser(engineeringId, "sumauthor", "employee");
    const otherUser = await createUser(engineeringId, "sumother", "employee");
    const outsiderUser = await createUser(salesId, "sumoutsider", "employee");
    lead = await login(leadUser.email, PASSWORD);
    author = await login(authorUser.email, PASSWORD);
    other = await login(otherUser.email, PASSWORD);
    outsider = await login(outsiderUser.email, PASSWORD);

    const types = await get(admin, "/meetings/types").expect(200);
    const created = await post(admin, "/meetings", { departmentId: engineeringId, typeId: types.body.data[0].id, title: `Summary ${stamp}`, startsAt: "2026-12-20T08:00:00.000Z" }).expect(201);
    meetingId = created.body.data.id;

    const project = await post(admin, "/engineering/projects", { departmentId: engineeringId, key: `SM${stamp.slice(-4)}`, name: `Summary project ${stamp}`, ownerId: admin.userId }).expect(201);
    projectId = project.body.data.id;
  });

  afterAll(async () => {
    if (app) await app.close();
  });

  it("lets any member of the department write sections and points, and reads them with a version", async () => {
    const first = await section(author, "Decisions");
    const written = await point(author, first.id, "Ship on Friday", "DECISION");
    const second = await point(other, first.id, "Keep one board");

    const summary = await get(other, `/meetings/${meetingId}/summary`).expect(200);
    expect(summary.body.data.sections).toHaveLength(1);
    const points = summary.body.data.sections[0].points;
    expect(points.map((item: { id: string }) => item.id)).toEqual([written.id, second.id]);
    expect(points[0].kind).toBe("DECISION");
    expect(points[0].canEdit).toBe(false);
    expect(summary.body.data.version).toBeGreaterThanOrEqual(3);
    expect(summary.headers.etag).toBe(`W/"${summary.body.data.version}"`);
  });

  it("answers 304 when nothing changed, and exposes a cheap version", async () => {
    const summary = await get(author, `/meetings/${meetingId}/summary`).expect(200);
    const version = summary.body.data.version as number;
    await get(author, `/meetings/${meetingId}/summary`).set("If-None-Match", `W/"${version}"`).expect(304);
    const small = await get(author, `/meetings/${meetingId}/summary/version`).expect(200);
    expect(small.body.data).toEqual({ version });
    await section(author, "Later");
    await get(author, `/meetings/${meetingId}/summary`).set("If-None-Match", `W/"${version}"`).expect(200);
  });

  it("cleans scripts, handlers, and unsafe links before saving", async () => {
    const holder = await section(author, "Unsafe");
    const response = await post(author, `/meetings/summary/sections/${holder.id}/points`, {
      content: {
        type: "doc",
        content: [
          {
            type: "paragraph",
            attrs: { onclick: "steal()" },
            content: [
              { type: "text", text: "click ", marks: [{ type: "link", attrs: { href: "javascript:alert(1)" } }] },
              { type: "text", text: "safe", marks: [{ type: "link", attrs: { href: "https://solektra.rw", onmouseover: "x" } }] },
              { type: "script", content: [{ type: "text", text: "evil()" }] },
            ],
          },
        ],
      },
    }).expect(201);
    const stored = JSON.stringify(response.body.data.content);
    expect(stored).not.toMatch(/javascript|onclick|onmouseover|script/);
    expect(stored).toContain("https://solektra.rw");
    await post(author, `/meetings/summary/sections/${holder.id}/points`, { content: doc("") }).expect(422);
    await post(author, `/meetings/summary/sections/${holder.id}/points`, { content: "<b>raw</b>" }).expect(422);
  });

  it("limits editing to the author, the organizer, and team leads, and keeps revisions", async () => {
    const holder = await section(author, "Editing");
    const written = await point(author, holder.id, "Original");
    await patch(other, `/meetings/summary/points/${written.id}`, { version: written.version, content: doc("Hijack") }).expect(403);
    await del(other, `/meetings/summary/points/${written.id}`).expect(403);

    const saved = await patch(author, `/meetings/summary/points/${written.id}`, { version: written.version, content: doc("Edited") }).expect(200);
    expect(saved.body.data.version).toBe(written.version + 1);
    const byLead = await patch(lead, `/meetings/summary/points/${written.id}`, { version: saved.body.data.version, content: doc("Lead edit") }).expect(200);
    expect(byLead.body.data.plainText).toBe("Lead edit");

    const revisions = await get(other, `/meetings/summary/points/${written.id}/revisions`).expect(200);
    expect(revisions.body.data.map((item: { plainText: string }) => item.plainText)).toEqual(["Lead edit", "Edited", "Original"]);
  });

  it("lets two people edit different points but stops the second edit of the same point", async () => {
    const holder = await section(author, "Concurrent");
    const one = await point(author, holder.id, "One");
    const two = await point(lead, holder.id, "Two");
    await Promise.all([
      patch(author, `/meetings/summary/points/${one.id}`, { version: one.version, content: doc("One edited") }).expect(200),
      patch(lead, `/meetings/summary/points/${two.id}`, { version: two.version, content: doc("Two edited") }).expect(200),
    ]);
    await patch(author, `/meetings/summary/points/${one.id}`, { version: one.version, content: doc("Stale") }).expect(409).expect((response) => {
      expect(response.body.code).toBe("VERSION_CONFLICT");
      expect(response.body.data.plainText).toBe("One edited");
    });
  });

  it("reorders sections and moves a point to another section", async () => {
    const a = await section(author, "Move A");
    const b = await section(author, "Move B");
    const moved = await point(author, a.id, "Travels");
    await patch(author, `/meetings/summary/sections/${b.id}`, { version: b.version, position: 0 }).expect(200);
    await patch(author, `/meetings/summary/points/${moved.id}`, { version: moved.version, sectionId: b.id, position: 0 }).expect(200);
    const summary = await get(author, `/meetings/${meetingId}/summary`).expect(200);
    const sections = summary.body.data.sections as Array<{ id: string; points: Array<{ id: string }> }>;
    expect(sections[0].id).toBe(b.id);
    expect(sections.find((item) => item.id === b.id)!.points.map((item) => item.id)).toEqual([moved.id]);
    expect(sections.find((item) => item.id === a.id)!.points).toHaveLength(0);
  });

  it("keeps the summary from people outside the department", async () => {
    const holder = await section(author, "Private");
    const written = await point(author, holder.id, "Internal");
    await get(outsider, `/meetings/${meetingId}/summary`).expect(404);
    await get(outsider, `/meetings/${meetingId}/summary/version`).expect(404);
    await post(outsider, `/meetings/${meetingId}/summary/sections`, { title: "Nope" }).expect(404);
    await post(outsider, `/meetings/summary/sections/${holder.id}/points`, { content: doc("Nope") }).expect(404);
    await post(outsider, `/meetings/summary/points/${written.id}/tickets`, { projectId }).expect(403);
    await get(outsider, `/meetings/summary/points/${written.id}/revisions`).expect(404);
  });

  it("lets a team lead create a ticket from a point, and keeps the link both ways", async () => {
    const holder = await section(author, "Actions");
    const written = await point(author, holder.id, "Write the rollout plan\nThen share it", "ACTION");
    await post(author, `/meetings/summary/points/${written.id}/tickets`, { projectId }).expect(403);

    const created = await post(lead, `/meetings/summary/points/${written.id}/tickets`, { projectId, assigneeId: author.userId, priority: "HIGH", dueDate: "2026-12-30" }).expect(201);
    const ticket = created.body.data;
    expect(ticket.title).toBe("Write the rollout plan");
    expect(ticket.assignee.id).toBe(author.userId);
    expect(ticket.sourceMeeting).toMatchObject({ id: meetingId });

    const reread = await get(lead, `/engineering/work/${ticket.id}`).expect(200);
    expect(reread.body.data.sourceMeeting.id).toBe(meetingId);
    expect(reread.body.data.sourcePointId).toBe(written.id);
    const history = await get(lead, `/engineering/work/${ticket.id}/history`).expect(200);
    expect(JSON.stringify(history.body.data)).toContain("From the meeting");

    const summary = await get(author, `/meetings/${meetingId}/summary`).expect(200);
    const linked = summary.body.data.sections.flatMap((item: { points: Array<{ id: string; work: Array<{ id: string; status: string }> }> }) => item.points).find((item: { id: string }) => item.id === written.id);
    expect(linked.work.map((item: { id: string }) => item.id)).toEqual([ticket.id]);
    expect(linked.work[0].status).toBe("BACKLOG");
  });

  it("removes a point or a section, with the rules for who may", async () => {
    const holder = await section(author, "Removal");
    await point(other, holder.id, "Someone else's point");
    await del(author, `/meetings/summary/sections/${holder.id}`).expect(403);
    await del(lead, `/meetings/summary/sections/${holder.id}`).expect(200);
    const own = await section(author, "Own section");
    const written = await point(author, own.id, "Mine");
    await del(author, `/meetings/summary/points/${written.id}`).expect(200);
    await del(author, `/meetings/summary/sections/${own.id}`).expect(200);
  });
});
