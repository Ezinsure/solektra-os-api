import { Injectable, Logger, OnApplicationBootstrap, OnApplicationShutdown } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { AppConfig } from "../config/app-config.service";
import { PrismaService } from "../database/prisma.service";

/** Thrown by a handler when trying again cannot help, for example when the provider rejects the message itself. */
export class PermanentJobError extends Error {}

export interface JobContext {
  id: string;
  attempts: number;
  maxAttempts: number;
  /** True when a failure now will not be retried. */
  final: boolean;
}

export type JobHandler<T = never> = (payload: T, job: JobContext) => Promise<void>;

interface Registration {
  handler: JobHandler<never>;
  /** Replace the stored payload with an empty one once the job ends, because it holds something secret. */
  scrubPayload: boolean;
}

interface ClaimedJob {
  id: string;
  type: string;
  payload: unknown;
  attempts: number;
  maxAttempts: number;
}

export interface EnqueueOptions {
  runAt?: Date;
  maxAttempts?: number;
}

const TICK_MS = 2_000;
const BATCH = 10;
/** A job that has been running this long is assumed to belong to a server that stopped. */
const STALE_MS = 5 * 60_000;
const BACKOFF_BASE_MS = 30_000;
const BACKOFF_MAX_MS = 60 * 60_000;
const KEEP_DONE_MS = 7 * 24 * 3_600_000;
const KEEP_FAILED_MS = 30 * 24 * 3_600_000;
const PURGE_EVERY_MS = 10 * 60_000;

/** Seconds to wait before the next try: 30 seconds, then doubling, up to one hour. */
export function backoffMs(attempts: number): number {
  return Math.min(BACKOFF_BASE_MS * 2 ** Math.max(0, attempts - 1), BACKOFF_MAX_MS);
}

/**
 * A small job queue kept in the database. It needs no extra service: the server that receives a request
 * adds a row, and any running server picks rows up. A row is claimed by one server at a time, retried
 * with growing delays, and kept with its last error when it keeps failing.
 */
@Injectable()
export class JobsService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(JobsService.name);
  private readonly handlers = new Map<string, Registration>();
  private timer: NodeJS.Timeout | undefined;
  private active: Promise<unknown> = Promise.resolve();
  private lastPurge = 0;
  private stopped = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: AppConfig,
  ) {}

  register<T>(type: string, handler: JobHandler<T>, options: { scrubPayload?: boolean } = {}): void {
    this.handlers.set(type, { handler: handler as JobHandler<never>, scrubPayload: options.scrubPayload ?? false });
  }

  async enqueue(type: string, payload: object, options: EnqueueOptions = {}): Promise<string> {
    const job = await this.prisma.job.create({
      data: {
        type,
        payload: payload as Prisma.InputJsonValue,
        ...(options.runAt ? { runAt: options.runAt } : {}),
        ...(options.maxAttempts ? { maxAttempts: options.maxAttempts } : {}),
      },
      select: { id: true },
    });
    return job.id;
  }

  onApplicationBootstrap(): void {
    const autorun = this.config.env.JOBS_AUTORUN ?? this.config.env.NODE_ENV !== "test";
    if (!autorun) return;
    this.timer = setInterval(() => {
      this.active = this.active.then(() => this.runDue().catch((error: unknown) => this.logger.error(`Job run failed: ${describe(error)}`)));
    }, TICK_MS);
    this.timer.unref();
  }

  async onApplicationShutdown(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    await this.active.catch(() => undefined);
  }

  /** Runs jobs that are due. Returns how many ran. */
  async runDue(limit = BATCH): Promise<number> {
    if (this.stopped) return 0;
    const now = new Date();
    const claimed = await this.claim(now, limit);
    for (const job of claimed) await this.execute(job);
    if (now.getTime() - this.lastPurge > PURGE_EVERY_MS) {
      this.lastPurge = now.getTime();
      await this.purge(now).catch((error: unknown) => this.logger.warn(`Could not purge old jobs: ${describe(error)}`));
    }
    return claimed.length;
  }

  /** Runs due jobs until none are left, including jobs that were added by other jobs. For tests and scripts. */
  async drain(maxRounds = 20): Promise<number> {
    let total = 0;
    for (let round = 0; round < maxRounds; round += 1) {
      const ran = await this.runDue();
      if (ran === 0) break;
      total += ran;
    }
    return total;
  }

  private claim(now: Date, limit: number): Promise<ClaimedJob[]> {
    const stale = new Date(now.getTime() - STALE_MS);
    return this.prisma.$queryRaw<ClaimedJob[]>(Prisma.sql`
      UPDATE jobs
      SET status = 'running', locked_at = ${now}, attempts = attempts + 1
      WHERE id IN (
        SELECT id FROM jobs
        WHERE (status = 'pending' AND run_at <= ${now}) OR (status = 'running' AND locked_at < ${stale})
        ORDER BY run_at ASC
        LIMIT ${limit}
        FOR UPDATE SKIP LOCKED
      )
      RETURNING id, type, payload, attempts, max_attempts AS "maxAttempts"
    `);
  }

  private async execute(job: ClaimedJob): Promise<void> {
    const registration = this.handlers.get(job.type);
    if (!registration) {
      await this.finish(job, "failed", `No handler is registered for ${job.type}.`, true);
      return;
    }
    const last = job.attempts >= job.maxAttempts;
    try {
      await registration.handler(job.payload as never, { id: job.id, attempts: job.attempts, maxAttempts: job.maxAttempts, final: last });
      await this.finish(job, "done", null, registration.scrubPayload);
    } catch (error) {
      const message = describe(error);
      if (error instanceof PermanentJobError || last) {
        this.logger.warn(`Job ${job.type} failed for good after ${job.attempts} tries: ${message}`);
        await this.finish(job, "failed", message, registration.scrubPayload);
        return;
      }
      this.logger.warn(`Job ${job.type} failed (try ${job.attempts} of ${job.maxAttempts}): ${message}`);
      await this.prisma.job.update({
        where: { id: job.id },
        data: { status: "pending", lockedAt: null, lastError: message, runAt: new Date(Date.now() + backoffMs(job.attempts)) },
      });
    }
  }

  private async finish(job: ClaimedJob, status: "done" | "failed", error: string | null, scrub: boolean) {
    await this.prisma.job.update({
      where: { id: job.id },
      data: {
        status,
        lockedAt: null,
        finishedAt: new Date(),
        lastError: error,
        ...(scrub ? { payload: {} } : {}),
      },
    });
  }

  private async purge(now: Date) {
    await this.prisma.job.deleteMany({
      where: {
        OR: [
          { status: "done", finishedAt: { lt: new Date(now.getTime() - KEEP_DONE_MS) } },
          { status: "failed", finishedAt: { lt: new Date(now.getTime() - KEEP_FAILED_MS) } },
        ],
      },
    });
  }
}

function describe(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error);
  return text.slice(0, 500);
}
