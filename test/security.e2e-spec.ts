import { INestApplication } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { execSync } from "child_process";
import request from "supertest";
import { App } from "supertest/types";
import { AppModule } from "../src/app.module";
import { configureApp } from "../src/bootstrap";
import { PrismaSessionStore } from "../src/database/prisma-session.store";
import { PrismaService } from "../src/database/prisma.service";

interface Session {
  agent: ReturnType<typeof request.agent>;
  token: string;
  userId: string;
}

const PASSWORD = "Engineering1";
const stamp = Date.now().toString().slice(-7);
const api = "/api/v1";
const MINUTE = 60_000;

describe("Security hardening (e2e)", () => {
  let app: INestApplication;
  let prisma: PrismaService;
  const server = () => app.getHttpServer() as App;

  let admin: Session;
  let engineeringId: string;

  async function open(target: INestApplication = app) {
    const agent = request.agent(target.getHttpServer() as App);
    const csrf = await agent.get(`${api}/auth/csrf`);
    return { agent, csrf: csrf.body.data.csrfToken as string };
  }

  async function login(email: string, password: string, target: INestApplication = app): Promise<Session> {
    const { agent, csrf } = await open(target);
    const response = await agent.post(`${api}/auth/login`).set("x-csrf-token", csrf).send({ email, password }).expect(201);
    return { agent, token: response.body.data.csrfToken, userId: response.body.data.user.id };
  }

  async function attempt(email: string, password: string, target: INestApplication = app) {
    const { agent, csrf } = await open(target);
    return agent.post(`${api}/auth/login`).set("x-csrf-token", csrf).send({ email, password });
  }

  const get = (session: Session, path: string) => session.agent.get(`${api}${path}`).set("x-csrf-token", session.token);
  const post = (session: Session, path: string, body: object = {}) => session.agent.post(`${api}${path}`).set("x-csrf-token", session.token).send(body);
  const del = (session: Session, path: string) => session.agent.delete(`${api}${path}`).set("x-csrf-token", session.token);

  async function createUser(label: string, roleKey = "employee") {
    const email = `${label}-${stamp}@solektra.rw`;
    const created = await post(admin, "/users", {
      email,
      firstName: label[0].toUpperCase() + label.slice(1),
      lastName: "Security",
      password: PASSWORD,
      departmentIds: [engineeringId],
      teamIds: [],
      roles: [{ roleKey, departmentId: engineeringId }],
    }).expect(201);
    return { email, id: created.body.data.id as string };
  }

  async function clearCounters() {
    await prisma.$executeRaw`DELETE FROM rate_limit_counters`;
  }

  async function bootApp(): Promise<INestApplication> {
    const created = await NestFactory.create(AppModule, { logger: ["error"], abortOnError: false });
    configureApp(created);
    await created.init();
    return created;
  }

  beforeAll(async () => {
    process.env.NODE_ENV = "test";
    process.env.DATABASE_URL = process.env.TEST_DATABASE_URL ?? "postgresql://solektra:solektra@127.0.0.1:54329/solektra_test?schema=public";
    process.env.SESSION_SECRET = "test-session-secret-with-32-characters-min";
    process.env.ADMIN_EMAIL = "admin@solektra.rw";
    process.env.ADMIN_PASSWORD = "SolektraAdmin1";
    execSync("npx prisma migrate deploy", { stdio: "inherit", env: process.env });
    app = await bootApp();
    prisma = app.get(PrismaService);
    await clearCounters();
    admin = await login("admin@solektra.rw", "SolektraAdmin1");
    const departments = await get(admin, "/departments").expect(200);
    engineeringId = departments.body.data.find((department: { code: string }) => department.code === "ENG").id;
  });

  afterAll(async () => {
    if (prisma) await clearCounters();
    if (app) await app.close();
  });

  describe("changes take effect on the next request", () => {
    it("blocks a user at once when a role is removed or the account is deactivated", async () => {
      const user = await createUser("revoked", "department_admin");
      const session = await login(user.email, PASSWORD);
      await get(session, "/users").expect(200);

      const current = (await get(admin, `/users/${user.id}`).expect(200)).body.data;
      const save = {
        email: current.email,
        firstName: current.firstName,
        lastName: current.lastName,
        departmentIds: [engineeringId],
        teamIds: [],
      };
      const update = (roles: object[]) => admin.agent.patch(`${api}/users/${user.id}`).set("x-csrf-token", admin.token).send({ ...save, roles });
      await update([{ roleKey: "employee", departmentId: engineeringId }]).expect(200);
      // The permission lookup was cached a moment ago. The demotion must still apply at once.
      await get(session, "/users").expect(403);

      await update([{ roleKey: "department_admin", departmentId: engineeringId }]).expect(200);
      await get(session, "/users").expect(200);

      await post(admin, `/users/${user.id}/deactivate`).expect(201);
      await get(session, "/users").expect(401);
      await get(session, "/auth/me").expect(401);
      await attempt(user.email, PASSWORD).then((response) => expect(response.status).toBe(401));

      await post(admin, `/users/${user.id}/reactivate`).expect(201);
      await login(user.email, PASSWORD);
    });
    it("ends every session when an administrator sets a new password", async () => {
      const user = await createUser("pwchange");
      const session = await login(user.email, PASSWORD);
      await get(session, "/auth/me").expect(200);
      const current = (await get(admin, `/users/${user.id}`).expect(200)).body.data;
      await admin.agent
        .patch(`${api}/users/${user.id}`)
        .set("x-csrf-token", admin.token)
        .send({
          email: current.email,
          firstName: current.firstName,
          lastName: current.lastName,
          password: "Different1234",
          departmentIds: [engineeringId],
          teamIds: [],
          roles: [{ roleKey: "employee", departmentId: engineeringId }],
        })
        .expect(200);
      await get(session, "/auth/me").expect(401);
    });
  });

  describe("sessions", () => {
    it("lists a user's sessions without exposing session identifiers, and ends one on request", async () => {
      const user = await createUser("sessions");
      const first = await login(user.email, PASSWORD);
      const second = await login(user.email, PASSWORD);

      const listed = (await get(first, "/auth/sessions").expect(200)).body.data as Array<Record<string, unknown>>;
      expect(listed).toHaveLength(2);
      expect(listed.filter((entry) => entry.current)).toHaveLength(1);
      const rows = await prisma.session.findMany({ where: { userId: user.id } });
      for (const row of rows) expect(JSON.stringify(listed)).not.toContain(row.sid);
      for (const entry of listed) expect(Object.keys(entry).sort()).toEqual(["current", "device", "expiresAt", "id", "ip", "lastActiveAt", "signedInAt"]);

      const other = listed.find((entry) => !entry.current)!;
      await del(first, `/auth/sessions/${other.id as string}`).expect(200);
      await get(second, "/auth/me").expect(401);
      await get(first, "/auth/me").expect(200);
      await del(first, "/auth/sessions/does-not-exist").expect(404);
    });

    it("does not let one user end another user's session", async () => {
      const mine = await createUser("sessionmine");
      const theirs = await createUser("sessiontheirs");
      const mineSession = await login(mine.email, PASSWORD);
      const theirSession = await login(theirs.email, PASSWORD);
      const theirHandle = ((await get(theirSession, "/auth/sessions").expect(200)).body.data as Array<{ id: string }>)[0].id;
      await del(mineSession, `/auth/sessions/${theirHandle}`).expect(404);
      await get(theirSession, "/auth/me").expect(200);
    });

    it("ends the other sessions, or all of them", async () => {
      const user = await createUser("sessionsall");
      const a = await login(user.email, PASSWORD);
      const b = await login(user.email, PASSWORD);
      const c = await login(user.email, PASSWORD);
      const ended = await post(a, "/auth/sessions/end-others").expect(200);
      expect(ended.body.data.ended).toBe(2);
      await get(b, "/auth/me").expect(401);
      await get(c, "/auth/me").expect(401);
      await get(a, "/auth/me").expect(200);
      await post(a, "/auth/logout-all").expect(200);
      await get(a, "/auth/me").expect(401);
      expect(await prisma.session.count({ where: { userId: user.id } })).toBe(0);
    });

    it("signs a user out after the inactivity time and after the absolute lifetime", async () => {
      const user = await createUser("idle");
      const store = app.get(PrismaSessionStore);

      async function age(patch: { startedAt?: number; lastSeenAt?: number }) {
        for (const row of await prisma.session.findMany({ where: { userId: user.id } })) {
          await prisma.session.update({ where: { sid: row.sid }, data: { data: { ...(row.data as object), ...patch } } });
          store.forget(row.sid);
        }
      }

      const idle = await login(user.email, PASSWORD);
      await get(idle, "/auth/me").expect(200);
      await age({ lastSeenAt: Date.now() - 31 * MINUTE });
      const expired = await get(idle, "/auth/me").expect(401);
      expect(expired.body.code).toBe("SESSION_EXPIRED");
      expect(expired.body.message).toMatch(/inactivity/i);
      expect(await prisma.session.count({ where: { userId: user.id } })).toBe(0);

      const long = await login(user.email, PASSWORD);
      await age({ startedAt: Date.now() - 9 * 60 * MINUTE, lastSeenAt: Date.now() - MINUTE });
      const finished = await get(long, "/auth/me").expect(401);
      expect(finished.body.code).toBe("SESSION_EXPIRED");
      expect(finished.body.message).toMatch(/maximum length/i);
    });

    it("keeps a session that is used, and lets the user extend it", async () => {
      const user = await createUser("extend");
      const store = app.get(PrismaSessionStore);
      const session = await login(user.email, PASSWORD);
      for (const row of await prisma.session.findMany({ where: { userId: user.id } })) {
        await prisma.session.update({ where: { sid: row.sid }, data: { data: { ...(row.data as object), lastSeenAt: Date.now() - 29 * MINUTE } } });
        store.forget(row.sid);
      }
      const warned = await get(session, "/auth/me").expect(200);
      // A request counts as activity, so using the session pushes its end out again.
      expect(new Date(warned.body.data.session.idleExpiresAt).getTime()).toBeGreaterThan(Date.now() + 29 * MINUTE);
      const extended = await post(session, "/auth/session/extend").expect(200);
      expect(new Date(extended.body.data.idleExpiresAt).getTime()).toBeGreaterThan(Date.now() + 28 * MINUTE);
      expect(extended.body.data.idleMinutes).toBe(30);
    });

    it("does not count background polling as activity", async () => {
      const user = await createUser("poll");
      const store = app.get(PrismaSessionStore);
      const session = await login(user.email, PASSWORD);
      const stale = Date.now() - 20 * MINUTE;
      for (const row of await prisma.session.findMany({ where: { userId: user.id } })) {
        await prisma.session.update({ where: { sid: row.sid }, data: { data: { ...(row.data as object), lastSeenAt: stale } } });
        store.forget(row.sid);
      }
      await get(session, "/auth/me").set("X-Background-Request", "1").expect(200);
      const [row] = await prisma.session.findMany({ where: { userId: user.id } });
      expect((row.data as { lastSeenAt: number }).lastSeenAt).toBe(stale);

      await get(session, "/auth/me").expect(200);
      const [touched] = await prisma.session.findMany({ where: { userId: user.id } });
      expect((touched.data as { lastSeenAt: number }).lastSeenAt).toBeGreaterThan(stale);
    });

    it("tells the browser when the session ends", async () => {
      const response = await get(admin, "/auth/me").expect(200);
      const header = response.headers["x-session-expires-at"];
      expect(Number.isNaN(new Date(header).getTime())).toBe(false);
      expect(new Date(header).getTime()).toBeGreaterThan(Date.now());
    });
  });

  describe("rate limits", () => {
    beforeEach(clearCounters);
    afterEach(clearCounters);

    it("limits sign-in attempts, counts unknown accounts the same way, and survives a restart", async () => {
      const user = await createUser("locked");
      for (let index = 0; index < 5; index += 1) {
        await attempt(user.email, "WrongPassword1").then((response) => expect(response.status).toBe(401));
      }
      const blocked = await attempt(user.email, "WrongPassword1");
      expect(blocked.status).toBe(429);
      expect(blocked.headers["retry-after"]).toBeDefined();
      expect(blocked.body.code).toBe("RATE_LIMITED");
      // Even the right password is refused while the limit holds.
      await attempt(user.email, PASSWORD).then((response) => expect(response.status).toBe(429));

      const restarted = await bootApp();
      try {
        await attempt(user.email, PASSWORD, restarted).then((response) => expect(response.status).toBe(429));
      } finally {
        await restarted.close();
      }

      const unknown = `nobody-${stamp}@solektra.rw`;
      for (let index = 0; index < 5; index += 1) {
        await attempt(unknown, "WrongPassword1").then((response) => expect(response.status).toBe(401));
      }
      await attempt(unknown, "WrongPassword1").then((response) => expect(response.status).toBe(429));

      await clearCounters();
      await login(user.email, PASSWORD);
    });

    it("clears the count after a successful sign-in", async () => {
      const user = await createUser("recovers");
      for (let index = 0; index < 4; index += 1) await attempt(user.email, "WrongPassword1");
      await login(user.email, PASSWORD);
      for (let index = 0; index < 4; index += 1) {
        await attempt(user.email, "WrongPassword1").then((response) => expect(response.status).toBe(401));
      }
    });

    it("limits password reset requests per account and per address", async () => {
      const user = await createUser("resets");
      const { agent, csrf } = await open();
      const ask = (email: string) => agent.post(`${api}/auth/password-reset`).set("x-csrf-token", csrf).send({ email });
      for (let index = 0; index < 4; index += 1) {
        const response = await ask(user.email);
        expect(response.status).toBe(201);
        expect(response.body.message).toMatch(/If an active account exists/);
      }
      // The fourth request is answered the same way but creates nothing.
      expect(await prisma.passwordReset.count({ where: { userId: user.id } })).toBe(3);

      let limited = 0;
      for (let index = 0; index < 8; index += 1) {
        const response = await ask(`nobody${index}-${stamp}@solektra.rw`);
        if (response.status === 429) limited += 1;
      }
      expect(limited).toBeGreaterThan(0);
    });

    it("limits search", async () => {
      let limited = 0;
      // Two fixed windows of 60 cannot hold 130 requests.
      for (let index = 0; index < 130; index += 1) {
        const response = await get(admin, "/workspace/search?q=zz");
        if (response.status === 429) limited += 1;
        else expect(response.status).toBe(200);
      }
      expect(limited).toBeGreaterThan(0);
    });

    it("limits report exports", async () => {
      let limited = 0;
      for (let index = 0; index < 25; index += 1) {
        const response = await get(admin, "/reporting/export?kind=management");
        if (response.status === 429) limited += 1;
        else expect(response.status).toBe(200);
      }
      expect(limited).toBeGreaterThan(0);
    });
  });

  describe("browser protections", () => {
    it("sends a content security policy and no-store caching on every response", async () => {
      const response = await request(server()).get(`${api}/health`);
      expect(response.headers["content-security-policy"]).toContain("default-src 'none'");
      expect(response.headers["content-security-policy"]).toContain("frame-ancestors 'none'");
      expect(response.headers["cache-control"]).toBe("no-store");
      expect(response.headers["x-content-type-options"]).toBe("nosniff");
      expect(response.headers["permissions-policy"]).toContain("camera=()");
      expect(response.headers["x-powered-by"]).toBeUndefined();
      const authed = await get(admin, "/auth/me").expect(200);
      expect(authed.headers["cache-control"]).toBe("no-store");
    });

    it("refuses oversized and malformed bodies without a server error", async () => {
      const { agent, csrf } = await open();
      const large = await agent.post(`${api}/auth/login`).set("x-csrf-token", csrf).send({ email: "a@b.co", password: "x".repeat(700_000) });
      expect(large.status).toBe(413);
      const broken = await agent.post(`${api}/auth/login`).set("x-csrf-token", csrf).set("Content-Type", "application/json").send("{not json");
      expect(broken.status).toBe(400);
      const long = await agent.post(`${api}/auth/login`).set("x-csrf-token", csrf).send({ email: "a@b.co", password: "x".repeat(300) });
      expect(long.status).toBe(422);
    });
  });

  describe("validation", () => {
    it("rejects malformed query strings and bodies with 422", async () => {
      await get(admin, "/users?limit=abc").expect(422);
      await get(admin, "/users?page=0").expect(422);
      await get(admin, "/users?limit=1000").expect(422);
      await get(admin, "/teams?departmentId=nope").expect(422);
      await get(admin, "/audit?page=-1").expect(422);
      await get(admin, "/audit?action=DROP TABLE").expect(422);
      await get(admin, "/audit?actorId=nope").expect(422);
      await get(admin, "/reporting/export?kind=everything").expect(422);
      await get(admin, `/workspace/search?q=${"a".repeat(101)}`).expect(422);
      await get(admin, "/workspace/files?resourceType=banana").expect(422);
      await get(admin, "/workspace/files?resourceId=nope").expect(422);
      await post(admin, "/users", { email: "x@y.co", firstName: "x".repeat(200), lastName: "y", password: PASSWORD, departmentIds: [engineeringId], teamIds: [], roles: [] }).expect(422);
      await post(admin, "/users", { email: "x@y.co", firstName: "x", lastName: "y", password: PASSWORD, departmentIds: Array(60).fill(engineeringId), teamIds: [], roles: [] }).expect(422);
      await post(admin, "/departments", { name: "n".repeat(500), code: "ZZ" }).expect(422);
      await admin.agent.patch(`${api}/reporting/projects/00000000-0000-4000-8000-000000000000/health`).set("x-csrf-token", admin.token).send({ health: "FINE" }).expect(422);
    });

    it("rejects uploads whose content does not match their type or that point at missing records", async () => {
      const upload = (content: Buffer, filename: string, contentType: string, fields: Record<string, string> = { departmentId: engineeringId }) => {
        let call = admin.agent.post(`${api}/workspace/files`).set("x-csrf-token", admin.token);
        for (const [key, value] of Object.entries(fields)) call = call.field(key, value);
        return call.attach("file", content, { filename, contentType });
      };
      await upload(Buffer.from("<html><script>alert(1)</script></html>"), "x.png", "image/png").expect(422);
      await upload(Buffer.from("hello"), "x.exe", "application/x-msdownload").expect(422);
      await upload(Buffer.from("hello"), "x.txt", "text/plain", { departmentId: "00000000-0000-4000-8000-000000000000" }).expect(422);
      await upload(Buffer.from("hello"), "x.txt", "text/plain", { departmentId: engineeringId, resourceType: "project", resourceId: "00000000-0000-4000-8000-000000000000" }).expect(422);
      await upload(Buffer.from("hello"), "x.txt", "text/plain", { departmentId: engineeringId, resourceType: "project" }).expect(422);
      await upload(Buffer.from("hello"), "ok.txt", "text/plain").expect(201);
    });
  });

  describe("audit", () => {
    it("records failed sign-ins, password reset requests, and session changes, and filters by action, actor, and time", async () => {
      const user = await createUser("audited");
      await attempt(user.email, "WrongPassword1");
      const session = await login(user.email, PASSWORD);
      await get(session, "/auth/sessions").expect(200);
      await post(session, "/auth/sessions/end-others").expect(200);
      const { agent, csrf } = await open();
      await agent.post(`${api}/auth/password-reset`).set("x-csrf-token", csrf).send({ email: user.email }).expect(201);

      const failed = await get(admin, `/audit?action=auth.login_failed&actorId=${user.id}`).expect(200);
      expect(failed.body.data.length).toBeGreaterThan(0);
      for (const entry of failed.body.data) expect(entry.action).toBe("auth.login_failed");

      const prefix = await get(admin, `/audit?action=auth.&actorId=${user.id}&limit=100`).expect(200);
      const actions = new Set(prefix.body.data.map((entry: { action: string }) => entry.action));
      expect(actions.has("auth.login_failed")).toBe(true);
      expect(actions.has("auth.sessions_ended")).toBe(true);
      expect(actions.has("auth.password_reset_requested")).toBe(true);

      const future = new Date(Date.now() + 24 * 60 * MINUTE).toISOString();
      const none = await get(admin, `/audit?from=${encodeURIComponent(future)}`).expect(200);
      expect(none.body.data).toHaveLength(0);
    });

    it("records comments and dependencies on work", async () => {
      const lead = await createUser("auditlead", "team_lead");
      const session = await login(lead.email, PASSWORD);
      const project = await post(admin, "/engineering/projects", { departmentId: engineeringId, key: `AU${stamp.slice(-4)}`, name: `Audit ${stamp}`, ownerId: admin.userId }).expect(201);
      await admin.agent.patch(`${api}/engineering/projects/${project.body.data.id}`).set("x-csrf-token", admin.token).send({ status: "ACTIVE" }).expect(200);
      const first = await post(admin, "/engineering/work", { projectId: project.body.data.id, kind: "TASK", title: "First" }).expect(201);
      const second = await post(admin, "/engineering/work", { projectId: project.body.data.id, kind: "TASK", title: "Second" }).expect(201);
      void session;
      await post(admin, `/engineering/work/${first.body.data.id}/comments`, { body: "A note" }).expect(201);
      await post(admin, `/engineering/work/${first.body.data.id}/dependencies`, { dependsOnId: second.body.data.id }).expect(201);
      const entries = await get(admin, `/audit?action=work.&limit=100`).expect(200);
      const mine = entries.body.data.filter((entry: { resourceId: string }) => entry.resourceId === first.body.data.id).map((entry: { action: string }) => entry.action);
      expect(mine).toEqual(expect.arrayContaining(["work.comment", "work.dependency_add"]));
      // The audit entry names the comment but never carries its text.
      const comment = entries.body.data.find((entry: { action: string; resourceId: string }) => entry.action === "work.comment" && entry.resourceId === first.body.data.id);
      expect(JSON.stringify(comment.metadata)).not.toContain("A note");
    });
  });
});
