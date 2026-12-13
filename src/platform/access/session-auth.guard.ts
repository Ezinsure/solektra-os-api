import { CanActivate, ExecutionContext, Injectable, UnauthorizedException } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { Request, Response } from "express";
import { AppConfig } from "../../config/app-config.service";
import { expiryOf, judge, policyFrom, SessionPolicy, shouldTouch } from "../auth/session-policy";
import { AccessService } from "./access.service";
import { IS_PUBLIC } from "./auth.decorators";

export const SESSION_EXPIRES_HEADER = "X-Session-Expires-At";

@Injectable()
export class SessionAuthGuard implements CanActivate {
  private readonly policy: SessionPolicy;

  constructor(
    private readonly reflector: Reflector,
    private readonly access: AccessService,
    config: AppConfig,
  ) {
    this.policy = policyFrom(config.env);
  }

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) {
      return true;
    }

    const http = context.switchToHttp();
    const request = http.getRequest<Request>();
    const userId = request.session?.userId;
    if (!userId) {
      throw new UnauthorizedException("Authentication required.");
    }

    const now = Date.now();
    const verdict = judge(request.session, now, this.policy);
    if (verdict !== "ok") {
      await this.endSession(request);
      throw new UnauthorizedException({
        message:
          verdict === "idle"
            ? "You were signed out after a period of inactivity. Sign in again."
            : "Your session reached its maximum length. Sign in again.",
        code: "SESSION_EXPIRED",
      });
    }

    const user = await this.access.activeUser(userId);
    if (!user) {
      throw new UnauthorizedException("Authentication required.");
    }

    if (request.session.startedAt === undefined) request.session.startedAt = now;
    // Polling by an open tab is not activity by the person, so it does not extend the session.
    const background = request.get("x-background-request") === "1";
    if (!background && shouldTouch(request.session, now, this.policy)) request.session.lastSeenAt = now;
    http.getResponse<Response>().setHeader(SESSION_EXPIRES_HEADER, expiryOf(request.session, now, this.policy).expiresAt.toISOString());

    request.currentUser = {
      id: user.id,
      email: user.email,
      firstName: user.firstName,
      lastName: user.lastName,
      status: user.status,
      timezone: user.timezone,
    };
    return true;
  }

  private endSession(request: Request): Promise<void> {
    return new Promise((resolve) => request.session.destroy(() => resolve()));
  }
}
