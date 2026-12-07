import { SessionData, Store } from "express-session";
import { PrismaService } from "./prisma.service";

type Callback<T = undefined> = (error?: unknown, result?: T) => void;

export class PrismaSessionStore extends Store {
  constructor(private readonly prisma: PrismaService) {
    super();
  }

  get(sid: string, callback: Callback<SessionData | null>): void {
    this.prisma.session
      .findUnique({ where: { sid } })
      .then((row) => {
        if (!row || row.expiresAt.getTime() <= Date.now()) {
          callback(undefined, null);
          return;
        }
        callback(undefined, row.data as unknown as SessionData);
      })
      .catch((error: unknown) => callback(error));
  }

  set(sid: string, session: SessionData, callback?: Callback): void {
    const expiresAt = this.expiresAt(session);
    const data = JSON.parse(JSON.stringify(session)) as object;
    const userId = session.userId ?? null;
    this.prisma.session
      .upsert({
        where: { sid },
        create: { sid, data, expiresAt, userId },
        update: { data, expiresAt, userId },
      })
      .then(() => callback?.())
      .catch((error: unknown) => callback?.(error));
  }

  destroy(sid: string, callback?: Callback): void {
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
