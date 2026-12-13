import { INestApplication } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { execSync } from "child_process";
import request from "supertest";
import { App } from "supertest/types";
import { AppModule } from "../src/app.module";
import { configureApp } from "../src/bootstrap";
import { JobsService } from "../src/jobs/jobs.service";
import { PrismaService } from "../src/database/prisma.service";
import { eventually } from "./support/eventually";

interface Session {
  agent: ReturnType<typeof request.agent>;
  token: string;
  userId: string;
}

const PASSWORD = "Engineering1";
const stamp = Date.now().toString().slice(-7);

describe("Meetings (e2e)", () => {
  let app: INestApplication;
  const server = () => app.getHttpServer() as App;
  const api = "/api/v1";

  let admin: Session;
  let lead: Session;
  let member: Session;
  let outsider: Session;
  let engineeringId: string;
  let otherDepartmentId: string;
  let planningTypeId: string;
  let standupTypeId: string;
  let memberId: string;
  let outsiderId: string;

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
  const post = (session: Session, path: string, body: object) => session.agent.post(`${api}${path}`).set("x-csrf-token", session.token).send(body);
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

  async function createMeeting(title: string, extra: object = {}) {
    const response = await post(admin, "/meetings", {
      departmentId: engineeringId,
      typeId: planningTypeId,
      title,
      startsAt: "2026-12-20T08:00:00.000Z",
      ...extra,
    }).expect(201);
    return response.body.data as { id: string; title: string; participants: Array<{ userId: string }> };
  }

  beforeAll(async () => {
    process.env.NODE_ENV = "test";
    process.env.DATABASE_URL =
      process.env.TEST_DATABASE_URL ?? "postgresql://solektra:solektra@127.0.0.1:54329/solektra_test?schema=public";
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
    const other = await post(admin, "/departments", { name: `Sales ${stamp}`, code: `SL${stamp}` }).expect(201);
    otherDepartmentId = other.body.data.id;

    const types = await get(admin, "/meetings/types").expect(200);
    planningTypeId = types.body.data.find((type: { key: string }) => type.key === "planning").id;
    standupTypeId = types.body.data.find((type: { key: string }) => type.key === "standup").id;

    const leadUser = await createUser(engineeringId, "meetlead", "team_lead");
    const memberUser = await createUser(engineeringId, "meetmember", "employee");
    const outsiderUser = await createUser(otherDepartmentId, "meetoutsider", "employee");
    memberId = memberUser.id;
    outsiderId = outsiderUser.id;
    lead = await login(leadUser.email, PASSWORD);
    member = await login(memberUser.email, PASSWORD);
    outsider = await login(outsiderUser.email, PASSWORD);
  });

  afterAll(async () => {
    if (app) await app.close();
  });

  it("no longer offers the contribution and requirement workflow", async () => {
    await get(admin, "/collaboration/meetings").expect(404);
    await get(admin, "/collaboration/contributions").expect(404);
    await get(admin, "/collaboration/requirements").expect(404);
    const prisma = app.get(PrismaService);
    const tables = await prisma.$queryRaw<Array<{ table_name: string }>>`
      SELECT table_name FROM information_schema.tables
      WHERE table_schema = 'public' AND table_name IN ('contributions', 'review_events', 'contribution_comments', 'contribution_types', 'requirements', 'requirement_conversions', 'requirement_work')`;
    expect(tables).toEqual([]);
    const permissions = await prisma.permission.findMany({
      where: { key: { in: ["meetings.review", "meetings.approve", "contributions.submit", "requirements.view", "requirements.convert"] } },
    });
    expect(permissions).toEqual([]);
  });

  it("creates a meeting with participants, agenda, and decisions and reads it back", async () => {
    const created = await post(admin, "/meetings", {
      departmentId: engineeringId,
      typeId: planningTypeId,
      title: "  Sprint planning  ",
      description: "Agree the next slice.",
      location: "Room 2",
      startsAt: "2026-12-20T08:00:00.000Z",
      endsAt: "2026-12-20T09:00:00.000Z",
      participantIds: [memberId],
    }).expect(201);
    const id = created.body.data.id as string;
    expect(created.body.data).toMatchObject({ title: "Sprint planning", status: "SCHEDULED", canUpdate: true });
    const participantIds = created.body.data.participants.map((entry: { userId: string }) => entry.userId).sort();
    expect(participantIds).toEqual([admin.userId, memberId].sort());

    await post(admin, `/meetings/${id}/agenda`, { title: "Review the board", notes: "Ten minutes" }).expect(201);
    const second = await post(admin, `/meetings/${id}/agenda`, { title: "Plan releases" }).expect(201);
    expect(second.body.data.position).toBe(2);
    await post(admin, `/meetings/${id}/decisions`, { title: "Ship on Friday", description: "Unless QA objects." }).expect(201);

    const detail = await get(member, `/meetings/${id}`).expect(200);
    expect(detail.body.data.canUpdate).toBe(false);
    expect(detail.body.data.agendaItems.map((item: { title: string }) => item.title)).toEqual(["Review the board", "Plan releases"]);
    expect(detail.body.data.decisions[0]).toMatchObject({ title: "Ship on Friday", recordedBy: { id: admin.userId } });
    expect(detail.body.data.type.key).toBe("planning");
  });

  it("edits a meeting and its agenda, participants, and decisions", async () => {
    const meeting = await createMeeting("Edit me");
    const updated = await patch(admin, `/meetings/${meeting.id}`, {
      title: "Edited",
      status: "IN_PROGRESS",
      location: "Room 9",
      notes: "Started late.",
      typeId: standupTypeId,
    }).expect(200);
    expect(updated.body.data).toMatchObject({ title: "Edited", status: "IN_PROGRESS", location: "Room 9", notes: "Started late." });
    expect(updated.body.data.type.key).toBe("standup");

    const cleared = await patch(admin, `/meetings/${meeting.id}`, { location: "", endsAt: null }).expect(200);
    expect(cleared.body.data.location).toBeNull();

    const agenda = await post(admin, `/meetings/${meeting.id}/agenda`, { title: "First" }).expect(201);
    const renamed = await patch(admin, `/meetings/${meeting.id}/agenda/${agenda.body.data.id}`, { title: "First, revised", notes: "Note" }).expect(200);
    expect(renamed.body.data).toMatchObject({ title: "First, revised", notes: "Note" });
    await del(admin, `/meetings/${meeting.id}/agenda/${agenda.body.data.id}`).expect(200);

    const added = await post(admin, `/meetings/${meeting.id}/participants`, { userId: memberId }).expect(201);
    expect(added.body.data.user.id).toBe(memberId);
    await post(admin, `/meetings/${meeting.id}/participants`, { userId: memberId }).expect(201);
    await del(admin, `/meetings/${meeting.id}/participants/${memberId}`).expect(200);
    await del(admin, `/meetings/${meeting.id}/participants/${admin.userId}`).expect(422);

    const decision = await post(admin, `/meetings/${meeting.id}/decisions`, { title: "Use the new board" }).expect(201);
    await patch(admin, `/meetings/${meeting.id}/decisions/${decision.body.data.id}`, { description: "Agreed by all." }).expect(200);
    await del(admin, `/meetings/${meeting.id}/decisions/${decision.body.data.id}`).expect(200);

    const detail = await get(admin, `/meetings/${meeting.id}`).expect(200);
    expect(detail.body.data.agendaItems).toEqual([]);
    expect(detail.body.data.decisions).toEqual([]);
    expect(detail.body.data.participants.map((entry: { userId: string }) => entry.userId)).toEqual([admin.userId]);
  });

  it("rejects invalid meetings", async () => {
    const base = { departmentId: engineeringId, typeId: planningTypeId, title: "Invalid", startsAt: "2026-12-20T08:00:00.000Z" };
    await post(admin, "/meetings", { ...base, title: "" }).expect(422);
    await post(admin, "/meetings", { ...base, startsAt: "tomorrow" }).expect(422);
    await post(admin, "/meetings", { ...base, endsAt: "2026-12-20T07:00:00.000Z" }).expect(422);
    await post(admin, "/meetings", { ...base, typeId: "00000000-0000-4000-8000-000000000000" }).expect(422);
    await post(admin, "/meetings", { ...base, participantIds: [outsiderId] }).expect(422);
    await post(admin, "/meetings", { ...base, projectId: "00000000-0000-4000-8000-000000000000" }).expect(422);
    await post(admin, "/meetings", { ...base, unexpected: true }).expect(422);
    const meeting = await createMeeting("Valid");
    await patch(admin, `/meetings/${meeting.id}`, { endsAt: "2026-12-20T07:00:00.000Z" }).expect(422);
    await patch(admin, `/meetings/${meeting.id}`, { status: "FINISHED" }).expect(422);
    await post(admin, `/meetings/${meeting.id}/participants`, { userId: outsiderId }).expect(422);
    await post(admin, `/meetings/${meeting.id}/agenda`, { title: "" }).expect(422);
  });

  it("follows the permissions and hides meetings from other departments", async () => {
    const meeting = await createMeeting("Engineering only");
    // An employee can read and cannot change.
    await get(member, `/meetings/${meeting.id}`).expect(200);
    await patch(member, `/meetings/${meeting.id}`, { title: "Nope" }).expect(403);
    await post(member, `/meetings/${meeting.id}/agenda`, { title: "Nope" }).expect(403);
    await post(member, "/meetings", { departmentId: engineeringId, typeId: planningTypeId, title: "Nope", startsAt: "2026-12-20T08:00:00.000Z" }).expect(403);
    // A team lead can create and change meetings in the department.
    const ledMeeting = await post(lead, "/meetings", { departmentId: engineeringId, typeId: planningTypeId, title: "Led", startsAt: "2026-12-21T08:00:00.000Z" }).expect(201);
    await patch(lead, `/meetings/${ledMeeting.body.data.id}`, { title: "Led again" }).expect(200);
    // A person in another department cannot see that the meeting exists.
    await get(outsider, `/meetings/${meeting.id}`).expect(404);
    await patch(outsider, `/meetings/${meeting.id}`, { title: "Nope" }).expect(403);
    await get(outsider, `/meetings/00000000-0000-4000-8000-000000000000`).expect(404);
    await get(outsider, `/meetings/people?departmentId=${engineeringId}`).expect(404);
    await post(outsider, "/meetings", { departmentId: engineeringId, typeId: planningTypeId, title: "Nope", startsAt: "2026-12-20T08:00:00.000Z" }).expect(403);
    const outsiderList = await get(outsider, "/meetings?limit=100").expect(200);
    expect(outsiderList.body.data.some((entry: { id: string }) => entry.id === meeting.id)).toBe(false);
    const filtered = await get(outsider, `/meetings?departmentId=${engineeringId}`).expect(200);
    expect(filtered.body.data).toEqual([]);
    expect(filtered.body.pagination.total).toBe(0);
  });

  it("lists with search, filters, sorting, and a bounded page size", async () => {
    const label = `Roadmap${stamp}`;
    await createMeeting(`${label} alpha`, { startsAt: "2030-01-10T08:00:00.000Z" });
    const beta = await createMeeting(`${label} beta`, { startsAt: "2030-01-11T08:00:00.000Z", typeId: standupTypeId });
    await createMeeting(`${label} old`, { startsAt: "2020-01-10T08:00:00.000Z", endsAt: "2020-01-10T09:00:00.000Z" });
    await patch(admin, `/meetings/${beta.id}`, { status: "COMPLETED" }).expect(200);

    const searched = await get(admin, `/meetings?search=${label}&sort=title&order=asc`).expect(200);
    expect(searched.body.data.map((entry: { title: string }) => entry.title)).toEqual([`${label} alpha`, `${label} beta`, `${label} old`]);
    expect(searched.body.pagination).toMatchObject({ page: 1, total: 3 });
    expect(searched.body.data[0]._count).toEqual({ participants: 1, agendaItems: 0, decisions: 0 });

    const upcoming = await get(admin, `/meetings?search=${label}&when=upcoming`).expect(200);
    expect(upcoming.body.data).toHaveLength(2);
    const past = await get(admin, `/meetings?search=${label}&when=past`).expect(200);
    expect(past.body.data.map((entry: { title: string }) => entry.title)).toEqual([`${label} old`]);
    const completed = await get(admin, `/meetings?search=${label}&status=COMPLETED`).expect(200);
    expect(completed.body.data.map((entry: { id: string }) => entry.id)).toEqual([beta.id]);
    const byType = await get(admin, `/meetings?search=${label}&typeId=${standupTypeId}`).expect(200);
    expect(byType.body.data).toHaveLength(1);
    const paged = await get(admin, `/meetings?search=${label}&sort=title&order=asc&limit=2&page=2`).expect(200);
    expect(paged.body.data).toHaveLength(1);
    expect(paged.body.pagination).toMatchObject({ page: 2, limit: 2, total: 3, totalPages: 2 });

    await get(admin, "/meetings?limit=101").expect(422);
    await get(admin, "/meetings?sort=organizerId").expect(422);
    await get(admin, "/meetings?status=WHENEVER").expect(422);
  });

  it("lists the people who can be invited and notifies participants who were added", async () => {
    const people = await get(lead, `/meetings/people?departmentId=${engineeringId}`).expect(200);
    const ids = people.body.data.map((entry: { id: string }) => entry.id);
    expect(ids).toContain(memberId);
    expect(ids).not.toContain(outsiderId);
    await get(admin, "/meetings/people").expect(422);

    const meeting = await createMeeting("Invite people", { participantIds: [memberId] });
    await eventually(async () => {
      await app.get(JobsService).drain();
      const notifications = await get(member, "/notifications").expect(200);
      expect(
        notifications.body.data.some((entry: { resourceId: string; title: string }) => entry.resourceId === meeting.id && entry.title === "You were added to a meeting"),
      ).toBe(true);
    });
  });

  it("keeps notification preferences at their new address", async () => {
    const saved = await patch(member, "/notifications/preferences", { inApp: true, email: false }).expect(200);
    expect(saved.body.data).toEqual({ inApp: true, email: false });
    const read = await get(member, "/notifications/preferences").expect(200);
    expect(read.body.data.inApp).toBe(true);
    await patch(member, "/notifications/preferences", { inApp: "yes" }).expect(422);
  });
});
