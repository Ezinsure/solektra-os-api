import { INestApplication } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { execSync } from "child_process";
import request from "supertest";
import { App } from "supertest/types";
import { vi } from "vitest";
import { AppModule } from "../src/app.module";
import { configureApp } from "../src/bootstrap";
import { PrismaService } from "../src/database/prisma.service";
import { JobsService, PermanentJobError } from "../src/jobs/jobs.service";
import { MAIL_TRANSPORT, MailMessage, MailTransport } from "../src/mail/mail.transport";
import { eventually } from "./support/eventually";

interface Session {
  agent: ReturnType<typeof request.agent>;
  token: string;
  userId: string;
}

const PASSWORD = "Engineering1";
const stamp = Date.now().toString().slice(-7);
const api = "/api/v1";
const doc = (text: string) => ({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text }] }] });

describe("Notifications, email, and background jobs (e2e)", () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let jobs: JobsService;
  let send: ReturnType<typeof vi.spyOn>;
  const sent: MailMessage[] = [];
  const server = () => app.getHttpServer() as App;

  let admin: Session;
  let worker: Session;
  let workerEmail: string;
  let engineeringId: string;
  let projectId: string;

  async function open() {
    const agent = request.agent(server());
    const csrf = await agent.get(`${api}/auth/csrf`);
    return { agent, csrf: csrf.body.data.csrfToken as string };
  }

  async function login(email: string, password: string): Promise<Session> {
    const { agent, csrf } = await open();
    const response = await agent.post(`${api}/auth/login`).set("x-csrf-token", csrf).send({ email, password }).expect(201);
    return { agent, token: response.body.data.csrfToken, userId: response.body.data.user.id };
  }

  const get = (session: Session, path: string) => session.agent.get(`${api}${path}`).set("x-csrf-token", session.token);
  const post = (session: Session, path: string, body: object = {}) => session.agent.post(`${api}${path}`).set("x-csrf-token", session.token).send(body);
  const patch = (session: Session, path: string, body: object) => session.agent.patch(`${api}${path}`).set("x-csrf-token", session.token).send(body);

  async function createUser(label: string, roleKey = "employee") {
    const email = `${label}-${stamp}@solektra.rw`;
    const created = await post(admin, "/users", {
      email,
      firstName: label[0].toUpperCase() + label.slice(1),
      lastName: "Notify",
      password: PASSWORD,
      departmentIds: [engineeringId],
      teamIds: [],
      roles: [{ roleKey, departmentId: engineeringId }],
    }).expect(201);
    return { email, id: created.body.data.id as string };
  }

  async function ticket(title: string, assigneeId?: string) {
    const created = await post(admin, "/engineering/work", { projectId, kind: "TASK", title, ...(assigneeId ? { assigneeId } : {}) }).expect(201);
    return created.body.data as { id: string; version: number };
  }

  async function titlesFor(session: Session) {
    const response = await get(session, "/notifications").expect(200);
    return (response.body.data as Array<{ title: string }>).map((entry) => entry.title);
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
    jobs = app.get(JobsService);
    const transport = app.get<MailTransport>(MAIL_TRANSPORT);
    send = vi.spyOn(transport, "send").mockImplementation((message: MailMessage) => {
      sent.push(message);
      return Promise.resolve({ id: `test-${sent.length}` });
    });
    // Jobs left by other test files must not decide what this one sees.
    await prisma.job.deleteMany();

    admin = await login("admin@solektra.rw", "SolektraAdmin1");
    const departments = await get(admin, "/departments").expect(200);
    engineeringId = departments.body.data.find((department: { code: string }) => department.code === "ENG").id;
    const user = await createUser("notifworker");
    workerEmail = user.email;
    worker = await login(user.email, PASSWORD);
    const project = await post(admin, "/engineering/projects", { departmentId: engineeringId, key: `NF${stamp.slice(-4)}`, name: `Notify project ${stamp}`, ownerId: admin.userId }).expect(201);
    projectId = project.body.data.id;
  });

  afterAll(async () => {
    if (app) await app.close();
  });

  describe("notifications", () => {
    it("creates the notification after the response, in a background job", async () => {
      const before = (await titlesFor(worker)).length;
      await ticket("First assignment", worker.userId);
      // The job is added just after the response. Until it runs, nothing has been created.
      await eventually(async () => {
        expect(await prisma.job.count({ where: { type: "notification.create", status: "pending" } })).toBeGreaterThan(0);
      });
      expect((await titlesFor(worker)).length).toBe(before);

      await jobs.drain();
      const titles = await titlesFor(worker);
      expect(titles.length).toBe(before + 1);
      expect(titles).toContain("Work was assigned to you");
    });

    it("points the notification at the ticket", async () => {
      const created = await ticket("Linked assignment", worker.userId);
      await eventually(async () => {
        expect(await prisma.job.count({ where: { type: "notification.create", status: "pending" } })).toBeGreaterThan(0);
      });
      await jobs.drain();
      const list = await get(worker, "/notifications").expect(200);
      const entry = list.body.data.find((item: { resourceId: string }) => item.resourceId === created.id);
      expect(entry.link).toBe(`/engineering/${projectId}/work/${created.id}`);
      expect(entry.body).toContain("Linked assignment");
    });

    it("tells the assignee and the reporter about a comment, but not the commenter", async () => {
      const created = await ticket("Needs discussion", worker.userId);
      await jobs.drain();
      await eventually(async () => {
        await jobs.drain();
        expect(await prisma.job.count({ where: { status: "pending" } })).toBe(0);
      });
      const adminBefore = (await titlesFor(admin)).filter((title) => title === "New comment on your work").length;
      const workerBefore = (await titlesFor(worker)).filter((title) => title === "New comment on your work").length;

      await post(worker, `/engineering/work/${created.id}/comments`, { body: "I can start tomorrow." }).expect(201);
      await eventually(async () => {
        await jobs.drain();
        const adminNow = (await titlesFor(admin)).filter((title) => title === "New comment on your work").length;
        expect(adminNow).toBe(adminBefore + 1);
      });
      const workerAfter = (await titlesFor(worker)).filter((title) => title === "New comment on your work").length;
      expect(workerAfter).toBe(workerBefore);

      await post(admin, `/engineering/work/${created.id}/comments`, { body: "Good." }).expect(201);
      await eventually(async () => {
        await jobs.drain();
        const workerNow = (await titlesFor(worker)).filter((title) => title === "New comment on your work").length;
        expect(workerNow).toBe(workerBefore + 1);
      });
    });

    it("tells the reporter when their ticket is blocked", async () => {
      const created = await ticket("Waiting on a vendor", worker.userId);
      const before = (await titlesFor(admin)).filter((title) => title === "Your work was marked as blocked").length;
      await patch(worker, `/engineering/work/${created.id}`, { version: created.version, status: "BLOCKED", reason: "Waiting for the vendor" }).expect(200);
      await eventually(async () => {
        await jobs.drain();
        const now = await get(admin, "/notifications").expect(200);
        const matches = now.body.data.filter((entry: { title: string; resourceId: string }) => entry.title === "Your work was marked as blocked" && entry.resourceId === created.id);
        expect(matches).toHaveLength(1);
        expect(matches[0].body).toContain("Waiting for the vendor");
      });
      const after = (await titlesFor(admin)).filter((title) => title === "Your work was marked as blocked").length;
      expect(after).toBe(before + 1);
    });

    it("tells people they were added to a meeting, and the author when a point becomes a task", async () => {
      const types = await get(admin, "/meetings/types").expect(200);
      const meeting = await post(admin, "/meetings", {
        departmentId: engineeringId,
        typeId: types.body.data[0].id,
        title: `Notify meeting ${stamp}`,
        startsAt: "2026-12-21T08:00:00.000Z",
        participantIds: [worker.userId],
      }).expect(201);
      const meetingId = meeting.body.data.id as string;
      await eventually(async () => {
        await jobs.drain();
        expect(await titlesFor(worker)).toContain("You were added to a meeting");
      });

      const section = await post(worker, `/meetings/${meetingId}/summary/sections`, { title: "Plans" }).expect(201);
      const written = await post(worker, `/meetings/summary/sections/${section.body.data.id}/points`, { content: doc("Draft the rollout notes") }).expect(201);
      await post(admin, `/meetings/summary/points/${written.body.data.id}/tickets`, { projectId }).expect(201);
      await eventually(async () => {
        await jobs.drain();
        expect(await titlesFor(worker)).toContain("A task was created from your point");
      });
    });

    it("counts unread cheaply, marks one read, and marks all read", async () => {
      const count = await get(worker, "/notifications/unread-count").expect(200);
      expect(count.body.data.count).toBeGreaterThan(1);
      const list = await get(worker, "/notifications").expect(200);
      const first = list.body.data[0];
      await post(worker, `/notifications/${first.id}/read`).expect(201);
      const afterOne = await get(worker, "/notifications/unread-count").expect(200);
      expect(afterOne.body.data.count).toBe(count.body.data.count - 1);

      // Nobody else can read or mark another person's notification.
      await post(admin, `/notifications/${first.id}/read`).expect(404);

      const all = await post(worker, "/notifications/read-all").expect(201);
      expect(all.body.data.updated).toBe(count.body.data.count - 1);
      const none = await get(worker, "/notifications/unread-count").expect(200);
      expect(none.body.data.count).toBe(0);
    });

    it("does not create an in-app notification when the person turned them off, and still emails when asked", async () => {
      const quiet = await createUser("notifquiet");
      const quietSession = await login(quiet.email, PASSWORD);
      await patch(quietSession, "/notifications/preferences", { inApp: false, email: true }).expect(200);
      sent.length = 0;
      await ticket("For the quiet one", quiet.id);
      await eventually(async () => {
        await jobs.drain();
        expect(sent.some((message) => message.to === quiet.email)).toBe(true);
      });
      const unread = await get(quietSession, "/notifications/unread-count").expect(200);
      expect(unread.body.data.count).toBe(0);
    });
  });

  describe("email", () => {
    it("emails a person who asked for it, records it, and links to the ticket", async () => {
      await patch(worker, "/notifications/preferences", { inApp: true, email: true }).expect(200);
      sent.length = 0;
      const created = await ticket("Emailed assignment", worker.userId);
      await eventually(async () => {
        await jobs.drain();
        expect(sent.some((message) => message.to === workerEmail && message.subject === "Work was assigned to you")).toBe(true);
      });
      const message = sent.find((entry) => entry.to === workerEmail && entry.subject === "Work was assigned to you")!;
      expect(message.text).toContain(`/engineering/${projectId}/work/${created.id}`);
      expect(message.text).toContain("Emailed assignment");
      expect(message.html).toContain("<a href=");

      const record = await prisma.mailOutbox.findFirst({ where: { toEmail: workerEmail, body: { contains: "Emailed assignment" } }, orderBy: { createdAt: "desc" } });
      expect(record?.status).toBe("sent");
      expect(record?.providerId).toMatch(/^test-/);
      expect(record?.sentAt).not.toBeNull();
      await patch(worker, "/notifications/preferences", { inApp: true, email: false }).expect(200);
    });

    it("keeps a reset link out of every stored record, and the link works once", async () => {
      const user = await createUser("resetter");
      sent.length = 0;
      const { agent, csrf } = await open();
      await agent.post(`${api}/auth/password-reset`).set("x-csrf-token", csrf).send({ email: user.email }).expect(201);
      await jobs.drain();

      const message = sent.find((entry) => entry.to === user.email);
      expect(message?.subject).toBe("Reset your Solektra OS password");
      const link = /http\S+\/reset-password#token=([A-Za-z0-9_-]+)/.exec(message?.text ?? "");
      expect(link).not.toBeNull();
      const token = link![1];
      expect(message?.html).toContain(`reset-password#token=${token}`);

      // The token is stored only as a hash. It is in no job, no outbox record, and no notification.
      const job = await prisma.job.findMany({ where: { type: "email.send" }, orderBy: { createdAt: "desc" }, take: 5 });
      expect(JSON.stringify(job)).not.toContain(token);
      const outbox = await prisma.mailOutbox.findFirst({ where: { toEmail: user.email }, orderBy: { createdAt: "desc" } });
      expect(outbox?.status).toBe("sent");
      expect(JSON.stringify(outbox)).not.toContain(token);

      const second = await open();
      await second.agent.post(`${api}/auth/password-reset/confirm`).set("x-csrf-token", second.csrf).send({ token, newPassword: "BrandNewPass9" }).expect(201);
      await login(user.email, "BrandNewPass9");
      const third = await open();
      await third.agent.post(`${api}/auth/password-reset/confirm`).set("x-csrf-token", third.csrf).send({ token, newPassword: "AnotherPass99" }).expect(422);
    });

    it("answers the same whether or not the account exists, and sends nothing for an unknown address", async () => {
      sent.length = 0;
      const { agent, csrf } = await open();
      const unknown = await agent.post(`${api}/auth/password-reset`).set("x-csrf-token", csrf).send({ email: `nobody-${stamp}@solektra.rw` }).expect(201);
      await jobs.drain();
      expect(sent).toHaveLength(0);
      expect(unknown.body.data).toEqual({ accepted: true });
    });

    it("retries a failed send later and records the failure, then delivers", async () => {
      const user = await createUser("retrier");
      sent.length = 0;
      send.mockRejectedValueOnce(new Error("The mail provider answered 503."));
      const { agent, csrf } = await open();
      await agent.post(`${api}/auth/password-reset`).set("x-csrf-token", csrf).send({ email: user.email }).expect(201);
      await jobs.drain();

      expect(sent).toHaveLength(0);
      const waiting = await prisma.job.findFirst({ where: { type: "email.send", status: "pending", attempts: 1 }, orderBy: { createdAt: "desc" } });
      expect(waiting?.lastError).toContain("503");
      expect(waiting!.runAt.getTime()).toBeGreaterThan(Date.now());
      const queued = await prisma.mailOutbox.findFirst({ where: { toEmail: user.email }, orderBy: { createdAt: "desc" } });
      expect(queued?.status).toBe("queued");
      expect(queued?.lastError).toContain("503");

      await prisma.job.update({ where: { id: waiting!.id }, data: { runAt: new Date(Date.now() - 1000) } });
      await jobs.drain();
      expect(sent.some((entry) => entry.to === user.email)).toBe(true);
      const done = await prisma.mailOutbox.findFirst({ where: { toEmail: user.email }, orderBy: { createdAt: "desc" } });
      expect(done?.status).toBe("sent");
      const finished = await prisma.job.findUnique({ where: { id: waiting!.id } });
      expect(finished?.status).toBe("done");
      expect(finished?.payload).toEqual({});
    });

    it("gives up at once when the provider rejects the message, and keeps the reason", async () => {
      const user = await createUser("rejected");
      send.mockRejectedValueOnce(new PermanentJobError("The mail provider answered 422: The domain is not verified."));
      const { agent, csrf } = await open();
      await agent.post(`${api}/auth/password-reset`).set("x-csrf-token", csrf).send({ email: user.email }).expect(201);
      await jobs.drain();
      const outbox = await prisma.mailOutbox.findFirst({ where: { toEmail: user.email }, orderBy: { createdAt: "desc" } });
      expect(outbox?.status).toBe("failed");
      expect(outbox?.lastError).toContain("not verified");
      const failed = await prisma.job.findFirst({ where: { type: "email.send", status: "failed" }, orderBy: { finishedAt: "desc" } });
      expect(failed?.attempts).toBe(1);
      expect(failed?.payload).toEqual({});
    });

    it("stops after the last allowed attempt", async () => {
      const user = await createUser("exhausted");
      send.mockRejectedValue(new Error("The mail provider answered 500."));
      try {
        const { agent, csrf } = await open();
        await agent.post(`${api}/auth/password-reset`).set("x-csrf-token", csrf).send({ email: user.email }).expect(201);
        for (let attempt = 0; attempt < 5; attempt += 1) {
          await prisma.job.updateMany({ where: { type: "email.send", status: "pending" }, data: { runAt: new Date(Date.now() - 1000) } });
          await jobs.drain();
        }
      } finally {
        send.mockImplementation((message: MailMessage) => {
          sent.push(message);
          return Promise.resolve({ id: `test-${sent.length}` });
        });
      }
      const outbox = await prisma.mailOutbox.findFirst({ where: { toEmail: user.email }, orderBy: { createdAt: "desc" } });
      expect(outbox?.status).toBe("failed");
      const failed = await prisma.job.findFirst({ where: { type: "email.send", status: "failed" }, orderBy: { finishedAt: "desc" } });
      expect(failed?.attempts).toBe(5);
    });
  });

  describe("the job queue", () => {
    it("runs each job once even when two runners start together", async () => {
      await prisma.job.deleteMany();
      const seen: string[] = [];
      jobs.register<{ n: string }>("test.once", async (payload) => {
        await new Promise((resolve) => setTimeout(resolve, 20));
        seen.push(payload.n);
      });
      for (let n = 0; n < 8; n += 1) await jobs.enqueue("test.once", { n: String(n) });
      const [first, second] = await Promise.all([jobs.runDue(), jobs.runDue()]);
      expect(first + second).toBe(8);
      expect([...seen].sort()).toEqual(["0", "1", "2", "3", "4", "5", "6", "7"]);
    });

    it("waits for a job's run time, and takes back a job whose server stopped", async () => {
      await prisma.job.deleteMany();
      const ran: string[] = [];
      jobs.register<{ name: string }>("test.timed", (payload) => {
        ran.push(payload.name);
        return Promise.resolve();
      });
      await jobs.enqueue("test.timed", { name: "later" }, { runAt: new Date(Date.now() + 60_000) });
      await jobs.enqueue("test.timed", { name: "now" });
      await jobs.drain();
      expect(ran).toEqual(["now"]);

      const abandoned = await prisma.job.create({ data: { type: "test.timed", payload: { name: "abandoned" }, status: "running", attempts: 1, lockedAt: new Date(Date.now() - 10 * 60_000) } });
      const recent = await prisma.job.create({ data: { type: "test.timed", payload: { name: "busy" }, status: "running", attempts: 1, lockedAt: new Date() } });
      await jobs.drain();
      expect(ran).toContain("abandoned");
      expect(ran).not.toContain("busy");
      expect((await prisma.job.findUnique({ where: { id: abandoned.id } }))?.status).toBe("done");
      expect((await prisma.job.findUnique({ where: { id: recent.id } }))?.status).toBe("running");
    });

    it("records a job with no handler as failed instead of looping on it", async () => {
      await prisma.job.deleteMany();
      const orphan = await jobs.enqueue("test.unknown", {});
      await jobs.drain();
      const row = await prisma.job.findUnique({ where: { id: orphan } });
      expect(row?.status).toBe("failed");
      expect(row?.lastError).toContain("No handler");
    });
  });
});
