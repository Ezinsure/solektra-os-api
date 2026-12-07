import { SessionData, Store } from "express-session";
import { PrismaService } from "./prisma.service";

type Callback<T = undefined> = (error?: unknown, result?: T) => void;

const READ_TTL_MS = 20_000;
const TOUCH_GAP_MS = 60_000;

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
