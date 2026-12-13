import { describeAgent, expiryOf, judge, policyFrom, sessionHandle, shouldTouch } from "./session-policy";

const policy = policyFrom({ SESSION_IDLE_MINUTES: 30, SESSION_ABSOLUTE_HOURS: 8 });
const start = Date.UTC(2026, 11, 13, 8, 0, 0);
const minute = 60_000;

describe("session policy", () => {
  it("keeps an active session", () => {
    expect(judge({ startedAt: start, lastSeenAt: start + 29 * minute }, start + 30 * minute - 1, policy)).toBe("ok");
  });

  it("ends a session after the idle time", () => {
    expect(judge({ startedAt: start, lastSeenAt: start }, start + 30 * minute, policy)).toBe("idle");
  });

  it("ends a session after the absolute lifetime even when it is active", () => {
    const now = start + 8 * 60 * minute;
    expect(judge({ startedAt: start, lastSeenAt: now - minute }, now, policy)).toBe("absolute");
  });

  it("treats a session without times as current", () => {
    expect(judge({}, start, policy)).toBe("ok");
  });

  it("reports the earlier of the two ends", () => {
    const nearEnd = start + 7 * 60 * minute + 50 * minute;
    const expiry = expiryOf({ startedAt: start, lastSeenAt: nearEnd }, nearEnd, policy);
    expect(expiry.expiresAt.getTime()).toBe(start + 8 * 60 * minute);
    expect(expiry.idleExpiresAt.getTime()).toBe(nearEnd + 30 * minute);
  });

  it("saves the last-seen time only when it is old enough", () => {
    expect(shouldTouch({ lastSeenAt: start }, start + 10_000, policy)).toBe(false);
    expect(shouldTouch({ lastSeenAt: start }, start + 30_000, policy)).toBe(true);
    expect(shouldTouch({}, start, policy)).toBe(true);
  });

  it("makes a stable handle that does not contain the session identifier", () => {
    const handle = sessionHandle("secret-session-id");
    expect(handle).toBe(sessionHandle("secret-session-id"));
    expect(handle).not.toContain("secret");
    expect(handle).not.toBe(sessionHandle("another-session-id"));
  });

  it("describes browsers plainly", () => {
    expect(describeAgent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120 Safari/537.36")).toBe("Chrome on Windows");
    expect(describeAgent("Mozilla/5.0 (Windows NT 10.0) Gecko/20100101 Firefox/120.0")).toBe("Firefox on Windows");
    expect(describeAgent(undefined)).toBe("Unknown device");
  });
});
