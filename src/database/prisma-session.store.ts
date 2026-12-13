import { Injectable } from "@nestjs/common";
import { SessionData, Store } from "express-session";
import { PrismaService } from "./prisma.service";

type Callback<T = undefined> = (error?: unknown, result?: T) => void;

/** Backstop only. Sessions ended through this server are forgotten at once. */
const READ_TTL_MS = 10_000;
const TOUCH_GAP_MS = 60_000;

@Injectable()
export class PrismaSessionStore extends Store {
  private readonly reads = new Map<string, { at: number; data: SessionData }>();
  private readonly writtenAt = new Map<string, number>();
  private readonly inflight = new Map<string, Promise<SessionData | null>>();

  constructor(private readonly prisma: PrismaService) {
    super();
  }

  get(sid: string, callback: Callback<SessionData | null>): void {
    const cached = this.reads.get(sid);
    if (cached && Date.now() - cached.at < READ_TTL_MS) {
      callback(undefined, structuredClone(cached.data));
      return;
    }

    const pending = this.inflight.get(sid);
    if (pending) {
      pending.then((data) => callback(undefined, data ? structuredClone(data) : null)).catch((error: unknown) => callback(error));
      return;
    }

    const promise = this.prisma.session
      .findUnique({ where: { sid } })
      .then((row) => {
        if (!row || row.expiresAt.getTime() <= Date.now()) {
          this.reads.delete(sid);
          return null;
        }
        const data = row.data as unknown as SessionData;
        this.reads.set(sid, { at: Date.now(), data });
        return data;
      })
      .finally(() => this.inflight.delete(sid));

    this.inflight.set(sid, promise);
    promise.then((data) => callback(undefined, data ? structuredClone(data) : null)).catch((error: unknown) => callback(error));
  }

  set(sid: string, session: SessionData, callback?: Callback): void {
    const expiresAt = this.expiresAt(session);
    const data = JSON.parse(JSON.stringify(session)) as SessionData;
    const userId = session.userId ?? null;
    this.reads.set(sid, { at: Date.now(), data });
    this.writtenAt.set(sid, Date.now());
    const stored = data as unknown as object;
    this.prisma.session
      .upsert({
        where: { sid },
        create: { sid, data: stored, expiresAt, userId },
        update: { data: stored, expiresAt, userId },
      })
      .then(() => callback?.())
      .catch((error: unknown) => callback?.(error));
  }

  destroy(sid: string, callback?: Callback): void {
    this.reads.delete(sid);
    this.writtenAt.delete(sid);
    this.prisma.session
      .delete({ where: { sid } })
      .then(() => callback?.())
      .catch((error: unknown) => {
        if (this.isMissingRecord(error)) {
          callback?.();
          return;
        }
        callback?.(error);
      });
  }

  touch(sid: string, session: SessionData, callback?: Callback): void {
    const lastWrite = this.writtenAt.get(sid) ?? 0;
    if (Date.now() - lastWrite < TOUCH_GAP_MS) {
      callback?.();
      return;
    }
    this.writtenAt.set(sid, Date.now());
    this.prisma.session
      .update({
        where: { sid },
        data: { expiresAt: this.expiresAt(session) },
      })
      .then(() => callback?.())
      .catch((error: unknown) => {
        if (this.isMissingRecord(error)) {
          callback?.();
          return;
        }
        callback?.(error);
      });
  }

  /** Drops what this server remembers about a session, after it was ended elsewhere. */
  forget(sid: string): void {
    this.reads.delete(sid);
    this.writtenAt.delete(sid);
    this.inflight.delete(sid);
  }

  /** Reads a stored session straight from the database, ignoring the local copy. */
  async fresh(sid: string): Promise<SessionData | null> {
    this.reads.delete(sid);
    const row = await this.prisma.session.findUnique({ where: { sid } });
    if (!row || row.expiresAt.getTime() <= Date.now()) return null;
    return row.data as unknown as SessionData;
  }

  /** The live sessions of a user, newest first. */
  async liveFor(userId: string) {
    const rows = await this.prisma.session.findMany({
      where: { userId, expiresAt: { gt: new Date() } },
      orderBy: { updatedAt: "desc" },
    });
    return rows.map((row) => ({ sid: row.sid, data: row.data as unknown as SessionData, createdAt: row.createdAt, updatedAt: row.updatedAt }));
  }

  /** Ends sessions of a user at once, optionally keeping one. Returns how many were ended. */
  async endFor(userId: string, except?: string): Promise<number> {
    const rows = await this.prisma.session.findMany({ where: { userId }, select: { sid: true } });
    const sids = rows.map((row) => row.sid).filter((sid) => sid !== except);
    sids.forEach((sid) => this.forget(sid));
    if (sids.length === 0) return 0;
    const result = await this.prisma.session.deleteMany({ where: { sid: { in: sids } } });
    return result.count;
  }

  /** Ends one session, but only when it belongs to the given user. */
  async endOne(userId: string, sid: string): Promise<boolean> {
    this.forget(sid);
    const result = await this.prisma.session.deleteMany({ where: { sid, userId } });
    return result.count > 0;
  }

  private expiresAt(session: SessionData): Date {
    const expires = session.cookie?.expires;
    if (expires) {
      return new Date(expires);
    }
    const maxAge = session.cookie?.maxAge ?? 8 * 60 * 60 * 1000;
    return new Date(Date.now() + maxAge);
  }

  private isMissingRecord(error: unknown): boolean {
    return (
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      (error as { code?: string }).code === "P2025"
    );
  }
}
