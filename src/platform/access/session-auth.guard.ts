import { CanActivate, ExecutionContext, Injectable, UnauthorizedException } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { AccountStatus } from "@prisma/client";
import { Request } from "express";
import { PrismaService } from "../../database/prisma.service";
import { IS_PUBLIC } from "./auth.decorators";

const USER_TTL_MS = 20_000;

interface CachedUser {
  at: number;
  user: {
    id: string;
    email: string;
    firstName: string;
    lastName: string;
    status: AccountStatus;
    timezone: string;
  };
}

const activeUsers = new Map<string, CachedUser>();

@Injectable()
export class SessionAuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly prisma: PrismaService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) {
      return true;
    }

    const request = context.switchToHttp().getRequest<Request>();
    const userId = request.session?.userId;
    if (!userId) {
      throw new UnauthorizedException("Authentication required.");
    }

    const cached = activeUsers.get(userId);
    const fresh = Boolean(cached && Date.now() - cached.at < USER_TTL_MS);
    const user = fresh
      ? cached!.user
      : await this.prisma.user.findUnique({
          where: { id: userId },
          select: { id: true, email: true, firstName: true, lastName: true, status: true, timezone: true },
        });
    if (!user || user.status !== AccountStatus.ACTIVE) {
      activeUsers.delete(userId);
      throw new UnauthorizedException("Authentication required.");
    }
    if (!fresh) activeUsers.set(userId, { at: Date.now(), user });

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
}
