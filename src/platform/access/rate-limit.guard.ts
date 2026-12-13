import { CanActivate, ExecutionContext, Injectable } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { Request } from "express";
import { RateLimitService, tooMany } from "../security/rate-limit.service";
import { RATE_LIMIT_KEY, RateLimitOptions } from "./auth.decorators";

/** Applies `@RateLimit` after the caller has been authenticated, so signed-in users are counted by account. */
@Injectable()
export class RateLimitGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly limits: RateLimitService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const options = this.reflector.getAllAndOverride<RateLimitOptions | undefined>(RATE_LIMIT_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (!options) return true;
    const request = context.switchToHttp().getRequest<Request>();
    if (options.whenQuery) {
      const value = request.query[options.whenQuery];
      if (typeof value !== "string" || value.trim() === "") return true;
    }
    const caller = request.currentUser?.id ?? `ip:${request.ip ?? "unknown"}`;
    const state = await this.limits.hit(`${options.bucket}:${caller}`, options);
    if (!state.allowed) {
      throw tooMany("Too many requests. Please wait a moment and try again.", state.retryAfterSeconds);
    }
    return true;
  }
}
