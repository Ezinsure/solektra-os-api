import { HttpException, HttpStatus, Injectable } from "@nestjs/common";
import { PrismaService } from "../../database/prisma.service";

export interface RateRule {
  /** Highest number of counted events in one window. */
  limit: number;
  windowMs: number;
}

export interface RateState {
  count: number;
  allowed: boolean;
  retryAfterSeconds: number;
}

/** The start of the fixed window that holds `now`. */
export function windowStart(now: number, windowMs: number): number {
  return Math.floor(now / windowMs) * windowMs;
}

/**
 * Rate limiting with counters in the database, so limits are shared by every server
 * instance and survive a restart. Windows are fixed, which allows a short burst at a window
 * boundary; that is accepted in exchange for a single query per event.
 */
@Injectable()
export class RateLimitService {
  constructor(private readonly prisma: PrismaService) {}

  /** Counts one event and reports whether the limit is now exceeded. */
  async hit(key: string, rule: RateRule, now = Date.now()): Promise<RateState> {
    const start = windowStart(now, rule.windowMs);
    const rows = await this.prisma.$queryRaw<{ count: number }[]>`
      INSERT INTO rate_limit_counters (key, window_start, count)
      VALUES (${key}, ${new Date(start).toISOString()}::timestamp, 1)
      ON CONFLICT (key, window_start) DO UPDATE SET count = rate_limit_counters.count + 1
      RETURNING count`;
    if (Math.random() < 0.01) void this.purge(now).catch(() => undefined);
    return this.state(rows[0]?.count ?? 1, rule, start, now);
  }

  /** The current state without counting an event. */
  async peek(key: string, rule: RateRule, now = Date.now()): Promise<RateState> {
    const start = windowStart(now, rule.windowMs);
    const rows = await this.prisma.$queryRaw<{ count: number }[]>`
      SELECT count FROM rate_limit_counters
      WHERE key = ${key} AND window_start = ${new Date(start).toISOString()}::timestamp`;
    return this.state(rows[0]?.count ?? 0, rule, start, now);
  }

  /** Forgets every window of a key, for example after a successful sign-in. */
  async reset(key: string): Promise<void> {
    await this.prisma.$executeRaw`DELETE FROM rate_limit_counters WHERE key = ${key}`;
  }

  /** Removes counters whose window ended more than a day ago. */
  async purge(now = Date.now()): Promise<number> {
    const before = new Date(now - 24 * 60 * 60 * 1000).toISOString();
    return this.prisma.$executeRaw`DELETE FROM rate_limit_counters WHERE window_start < ${before}::timestamp`;
  }

  /** Throws 429 with a Retry-After hint when the state is over the limit. */
  static assert(state: RateState, message: string): void {
    if (!state.allowed) throw tooMany(message, state.retryAfterSeconds);
  }

  private state(count: number, rule: RateRule, start: number, now: number): RateState {
    return {
      count,
      allowed: count <= rule.limit,
      retryAfterSeconds: Math.max(1, Math.ceil((start + rule.windowMs - now) / 1000)),
    };
  }
}

export function tooMany(message: string, retryAfterSeconds: number): HttpException {
  return new HttpException(
    { message, code: "RATE_LIMITED", data: { retryAfterSeconds } },
    HttpStatus.TOO_MANY_REQUESTS,
  );
}
