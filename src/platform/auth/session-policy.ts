import { createHash } from "node:crypto";

/**
 * Session lifetime rules.
 *
 * - Idle timeout: a session ends after this long without a request. It limits the time an
 *   unattended, unlocked screen can be used by someone else. Default 30 minutes.
 * - Absolute lifetime: a session ends this long after sign-in however active it is. It limits
 *   the value of a stolen session cookie and matches one working day. Default 8 hours.
 * - The last-seen time is saved at most once per `touchMs`, so most requests cause no write.
 */
export interface SessionPolicy {
  idleMs: number;
  absoluteMs: number;
  touchMs: number;
}

export interface SessionClock {
  startedAt?: number;
  lastSeenAt?: number;
}

export type SessionVerdict = "ok" | "idle" | "absolute";

export const TOUCH_MS = 30_000;

export function policyFrom(env: { SESSION_IDLE_MINUTES: number; SESSION_ABSOLUTE_HOURS: number }): SessionPolicy {
  return {
    idleMs: env.SESSION_IDLE_MINUTES * 60_000,
    absoluteMs: env.SESSION_ABSOLUTE_HOURS * 60 * 60_000,
    touchMs: TOUCH_MS,
  };
}

/** Sessions created before these fields existed carry no times and are treated as just started. */
export function judge(clock: SessionClock, now: number, policy: SessionPolicy): SessionVerdict {
  if (clock.startedAt !== undefined && now - clock.startedAt >= policy.absoluteMs) return "absolute";
  if (clock.lastSeenAt !== undefined && now - clock.lastSeenAt >= policy.idleMs) return "idle";
  return "ok";
}

/**
 * When the session ends if nothing else happens. The last-seen time is saved at most every
 * `touchMs`, so this can be earlier than the true end by up to that long, never later.
 */
export function expiryOf(clock: SessionClock, now: number, policy: SessionPolicy) {
  const startedAt = clock.startedAt ?? now;
  const lastSeenAt = clock.lastSeenAt ?? now;
  const idleExpiresAt = lastSeenAt + policy.idleMs;
  const absoluteExpiresAt = startedAt + policy.absoluteMs;
  return {
    idleExpiresAt: new Date(idleExpiresAt),
    absoluteExpiresAt: new Date(absoluteExpiresAt),
    expiresAt: new Date(Math.min(idleExpiresAt, absoluteExpiresAt)),
  };
}

/** True when the last-seen time is old enough to be saved again. */
export function shouldTouch(clock: SessionClock, now: number, policy: SessionPolicy): boolean {
  return clock.lastSeenAt === undefined || now - clock.lastSeenAt >= policy.touchMs;
}

/** A public handle for a session. The real session identifier is a secret and is never sent out. */
export function sessionHandle(sid: string): string {
  return createHash("sha256").update(`session-handle:${sid}`).digest("hex").slice(0, 32);
}

/** A short, readable name for a browser, from its user agent. Unknown agents are described plainly. */
export function describeAgent(agent: string | undefined): string {
  if (!agent) return "Unknown device";
  const browser = /Edg\//.test(agent)
    ? "Edge"
    : /OPR\/|Opera/.test(agent)
      ? "Opera"
      : /Firefox\//.test(agent)
        ? "Firefox"
        : /Chrome\//.test(agent)
          ? "Chrome"
          : /Safari\//.test(agent)
            ? "Safari"
            : null;
  const system = /Windows/.test(agent)
    ? "Windows"
    : /Android/.test(agent)
      ? "Android"
      : /iPhone|iPad|iOS/.test(agent)
        ? "iOS"
        : /Mac OS X|Macintosh/.test(agent)
          ? "macOS"
          : /Linux/.test(agent)
            ? "Linux"
            : null;
  if (browser && system) return `${browser} on ${system}`;
  return browser ?? system ?? "Unknown device";
}
