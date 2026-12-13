import { Injectable, NotFoundException } from "@nestjs/common";
import { AppConfig } from "../../config/app-config.service";
import { PrismaSessionStore } from "../../database/prisma-session.store";
import { AuditService } from "../audit/audit.service";
import { describeAgent, expiryOf, policyFrom, SessionPolicy, sessionHandle } from "./session-policy";

@Injectable()
export class SessionsService {
  private readonly policy: SessionPolicy;

  constructor(
    private readonly store: PrismaSessionStore,
    private readonly audit: AuditService,
    config: AppConfig,
  ) {
    this.policy = policyFrom(config.env);
  }

  /** The user's live sessions. Identifiers are replaced by handles; the real identifier stays secret. */
  async list(userId: string, currentSid: string) {
    const live = await this.store.liveFor(userId);
    const now = Date.now();
    return {
      message: "Sessions retrieved.",
      data: live.map((session) => ({
        id: sessionHandle(session.sid),
        current: session.sid === currentSid,
        device: describeAgent(session.data.userAgent),
        ip: session.data.ip ?? null,
        signedInAt: new Date(session.data.startedAt ?? session.createdAt.getTime()),
        lastActiveAt: new Date(session.data.lastSeenAt ?? session.updatedAt.getTime()),
        expiresAt: expiryOf(session.data, now, this.policy).expiresAt,
      })),
    };
  }

  async end(userId: string, handle: string, currentSid: string) {
    const live = await this.store.liveFor(userId);
    const target = live.find((session) => sessionHandle(session.sid) === handle);
    if (!target) throw new NotFoundException("Session not found.");
    await this.store.endOne(userId, target.sid);
    await this.audit.record({
      actorId: userId,
      action: "auth.session_ended",
      resourceType: "user",
      resourceId: userId,
      metadata: { current: target.sid === currentSid },
    });
    return { message: "Session ended.", data: { ended: 1, current: target.sid === currentSid } };
  }

  async endOthers(userId: string, currentSid: string) {
    const ended = await this.store.endFor(userId, currentSid);
    await this.audit.record({ actorId: userId, action: "auth.sessions_ended", resourceType: "user", resourceId: userId, metadata: { ended, keptCurrent: true } });
    return { message: ended === 1 ? "1 other session ended." : `${ended} other sessions ended.`, data: { ended } };
  }

  /** Ends every session of a user. Used when the account changes in a way that must cut access at once. */
  async endAll(userId: string, reason?: string): Promise<number> {
    const ended = await this.store.endFor(userId);
    if (reason) {
      await this.audit.record({ actorId: userId, action: "auth.sessions_ended", resourceType: "user", resourceId: userId, metadata: { ended, reason } });
    }
    return ended;
  }
}
