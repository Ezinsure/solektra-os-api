import { PermanentJobError, backoffMs } from "../jobs/jobs.service";
import { renderMail } from "./mail.templates";
import { LogTransport, ResendTransport } from "./mail.transport";

const message = { to: "person@example.com", subject: "Hello", text: "Body", html: "<p>Body</p>" };

function reply(status: number, body: unknown): typeof fetch {
  return (() => Promise.resolve(new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } }))) as typeof fetch;
}

describe("backoffMs", () => {
  it("doubles from thirty seconds and stops at one hour", () => {
    expect([1, 2, 3, 4].map(backoffMs)).toEqual([30_000, 60_000, 120_000, 240_000]);
    expect(backoffMs(20)).toBe(3_600_000);
  });
});

describe("renderMail", () => {
  it("builds a reset message with the link in text and html, and marks it secret", () => {
    const mail = renderMail({ name: "password_reset", firstName: "Aline", link: "https://app.example/reset-password#token=abc", minutes: 30 });
    expect(mail.subject).toBe("Reset your Solektra OS password");
    expect(mail.secret).toBe(true);
    expect(mail.text).toContain("https://app.example/reset-password#token=abc");
    expect(mail.text).toContain("30 minutes");
    expect(mail.html).toContain('href="https://app.example/reset-password#token=abc"');
  });

  it("escapes markup in names, titles, and text", () => {
    const mail = renderMail({ name: "notification", firstName: "<b>Eve</b>", title: 'Fix "<script>alert(1)</script>"', body: "a & b", link: null });
    expect(mail.html).not.toContain("<script>");
    expect(mail.html).not.toContain("<b>Eve</b>");
    expect(mail.html).toContain("&lt;script&gt;");
    expect(mail.html).toContain("a &amp; b");
    expect(mail.secret).toBe(false);
  });

  it("keeps a title on one line so it cannot split the subject", () => {
    const mail = renderMail({ name: "notification", firstName: "Eve", title: "First\r\nBcc: someone@example.com", body: "x", link: null });
    expect(mail.subject).not.toMatch(/[\r\n]/);
  });

  it("escapes a link so it cannot close the attribute", () => {
    const mail = renderMail({ name: "notification", firstName: "Eve", title: "T", body: "x", link: 'https://app.example/a"onmouseover="x' });
    expect(mail.html).not.toContain('"onmouseover="x');
  });
});

describe("ResendTransport", () => {
  it("returns the provider id on success and sends the key only as a header", async () => {
    let seen: { url: string; init: RequestInit } | undefined;
    const fetchImpl = ((url: string, init: RequestInit) => {
      seen = { url, init };
      return Promise.resolve(new Response(JSON.stringify({ id: "re_123" }), { status: 200 }));
    }) as unknown as typeof fetch;
    const result = await new ResendTransport("key-secret", "Solektra OS <no-reply@example.com>", fetchImpl).send(message);
    expect(result).toEqual({ id: "re_123" });
    expect(seen?.url).toBe("https://api.resend.com/emails");
    expect((seen?.init.headers as Record<string, string>).Authorization).toBe("Bearer key-secret");
    expect(String(seen?.init.body)).not.toContain("key-secret");
    expect(JSON.parse(String(seen?.init.body))).toMatchObject({ from: "Solektra OS <no-reply@example.com>", to: ["person@example.com"], subject: "Hello" });
  });

  it("asks for a retry on rate limits, outages, and network failures", async () => {
    for (const status of [429, 500, 503]) {
      const error = await new ResendTransport("k", "a@b.c", reply(status, { message: "busy" })).send(message).catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(Error);
      expect(error).not.toBeInstanceOf(PermanentJobError);
    }
    const offline = (() => Promise.reject(new TypeError("fetch failed"))) as typeof fetch;
    const failure = await new ResendTransport("k", "a@b.c", offline).send(message).catch((caught: unknown) => caught);
    expect(failure).not.toBeInstanceOf(PermanentJobError);
    expect((failure as Error).message).toContain("could not be reached");
  });

  it("gives up when the provider rejects the message, and reports why without the key", async () => {
    const error = await new ResendTransport("key-secret", "a@b.c", reply(403, { message: "The domain is not verified." })).send(message).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(PermanentJobError);
    expect((error as Error).message).toContain("403");
    expect((error as Error).message).toContain("not verified");
    expect((error as Error).message).not.toContain("key-secret");
  });
});

describe("LogTransport", () => {
  it("reports no provider id and never throws", async () => {
    await expect(new LogTransport().send(message)).resolves.toEqual({ id: null });
  });
});
