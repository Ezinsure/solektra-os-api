import { Injectable, Logger, UnauthorizedException, UnprocessableEntityException } from "@nestjs/common";
import { AccountStatus } from "@prisma/client";
import { Request } from "express";
import { AppConfig } from "../../config/app-config.service";
import { PrismaService } from "../../database/prisma.service";
import { MailService } from "../../mail/mail.service";
import { AuditService } from "../audit/audit.service";
import { hashPassword, hashToken, newToken, passwordErrors, verifyPassword } from "../security/password";
import { RateLimitService, RateRule, tooMany } from "../security/rate-limit.service";
import { expiryOf, policyFrom, SessionPolicy } from "./session-policy";
import { SessionsService } from "./sessions.service";

/** Failed sign-ins for one address and account. A success clears the count. */
const LOGIN_ACCOUNT: RateRule = { limit: 5, windowMs: 15 * 60_000 };
/** Failed sign-ins from one address, across accounts. Slows guessing of many accounts. */
const LOGIN_ADDRESS: RateRule = { limit: 40, windowMs: 15 * 60_000 };
/** Reset emails requested for one account. Extra requests are ignored without telling the caller. */
const RESET_ACCOUNT: RateRule = { limit: 3, windowMs: 60 * 60_000 };
/** How long a reset link works. */
const RESET_MINUTES = 30;

/**
 * Verified when the account does not exist, so a sign-in takes about as long either way and the
 * response time does not reveal whether an email is registered.
 */
let decoyHash: Promise<string> | undefined;
function decoy(): Promise<string> {
  decoyHash ??= hashPassword("decoy-password-for-equal-timing-1");
  return decoyHash;
}

@Injectable()
export class AuthService {
  private readonly policy: SessionPolicy;
  private readonly logger = new Logger(AuthService.name);
  private readonly appUrl: string;

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly limits: RateLimitService,
    private readonly sessions: SessionsService,
    private readonly mail: MailService,
    config: AppConfig,
  ) {
    this.policy = policyFrom(config.env);
    this.appUrl = config.env.APP_URL ?? config.env.FRONTEND_ORIGIN;
  }

  async login(email: string, password: string, request: Request) {
    const address = request.ip ?? "unknown";
    const accountKey = `login:${address}:${email.toLowerCase()}`;
    const addressKey = `login-address:${address}`;
    const [account, fromAddress] = await Promise.all([
      this.limits.peek(accountKey, LOGIN_ACCOUNT),
      this.limits.peek(addressKey, LOGIN_ADDRESS),
    ]);
    if (account.count >= LOGIN_ACCOUNT.limit) throw tooMany("Too many sign-in attempts. Try again later.", account.retryAfterSeconds);
    if (fromAddress.count >= LOGIN_ADDRESS.limit) throw tooMany("Too many sign-in attempts. Try again later.", fromAddress.retryAfterSeconds);

    const user = await this.prisma.user.findUnique({ where: { email: email.toLowerCase() } });
    const valid = await verifyPassword(password, user ? user.passwordHash : await decoy());
    if (!user || !valid || user.status !== AccountStatus.ACTIVE) {
      await Promise.all([this.limits.hit(accountKey, LOGIN_ACCOUNT), this.limits.hit(addressKey, LOGIN_ADDRESS)]);
      await this.audit.record({
        actorId: user?.id ?? null,
        action: "auth.login_failed",
        resourceType: "user",
        resourceId: user?.id ?? null,
        metadata: { reason: !user ? "unknown_account" : !valid ? "wrong_password" : "inactive_account", ip: address },
      });
      throw new UnauthorizedException("The email or password is incorrect.");
    }
    await this.limits.reset(accountKey);
    await regenerate(request);
    const now = Date.now();
    request.session.userId = user.id;
    request.session.csrfToken = newToken();
    request.session.startedAt = now;
    request.session.lastSeenAt = now;
    request.session.userAgent = (request.get("user-agent") ?? "").slice(0, 300);
    request.session.ip = address;
    await this.audit.record({
      actorId: user.id,
      action: "auth.login",
      resourceType: "user",
      resourceId: user.id,
    });
    return {
      message: "Signed in.",
      data: {
        csrfToken: request.session.csrfToken,
        user: profile(user),
      },
    };
  }

  async logout(request: Request) {
    const userId = request.session.userId;
    await new Promise<void>((resolve, reject) => {
      request.session.destroy((error) => (error ? reject(error) : resolve()));
    });
    if (userId) {
      await this.audit.record({
        actorId: userId,
        action: "auth.logout",
        resourceType: "user",
        resourceId: userId,
      });
    }
    return { message: "Signed out.", data: { signedOut: true } };
  }

  /** Signs the user out of every device, including this one. */
  async logoutEverywhere(request: Request) {
    const userId = request.session.userId!;
    const ended = await this.sessions.endAll(userId, "signed_out_everywhere");
    await new Promise<void>((resolve) => request.session.destroy(() => resolve()));
    return { message: "Signed out on every device.", data: { ended } };
  }

  /** Counts as activity and reports when the session now ends. Used by "stay signed in". */
  extend(request: Request) {
    request.session.lastSeenAt = Date.now();
    return { message: "Session extended.", data: this.sessionInfo(request) };
  }

  sessionInfo(request: Request) {
    const { idleExpiresAt, absoluteExpiresAt, expiresAt } = expiryOf(request.session, Date.now(), this.policy);
    return {
      expiresAt,
      idleExpiresAt,
      absoluteExpiresAt,
      idleMinutes: Math.round(this.policy.idleMs / 60_000),
    };
  }

  async me(userId: string, request?: Request) {
    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: userId },
      include: {
        departmentMemberships: { include: { department: true } },
        teamMemberships: { include: { team: true } },
        roleAssignments: {
          include: {
            role: { include: { permissions: { include: { permission: true } } } },
            department: true,
            team: true,
          },
        },
      },
    });
    const grants = user.roleAssignments.flatMap((assignment) =>
      assignment.role.permissions.map((link) => ({
        permission: link.permission.key,
        departmentId: assignment.departmentId,
        teamId: assignment.teamId,
      })),
    );
    return {
      message: "Profile retrieved.",
      data: {
        ...profile(user),
        departments: user.departmentMemberships.map((membership) => ({
          id: membership.department.id,
          name: membership.department.name,
          code: membership.department.code,
        })),
        teams: user.teamMemberships.map((membership) => ({
          id: membership.team.id,
          name: membership.team.name,
          departmentId: membership.team.departmentId,
        })),
        roles: user.roleAssignments.map((assignment) => ({
          key: assignment.role.key,
          name: assignment.role.name,
          departmentId: assignment.departmentId,
          teamId: assignment.teamId,
        })),
        grants,
        ...(request ? { session: this.sessionInfo(request) } : {}),
      },
    };
  }

  async changePassword(userId: string, currentPassword: string, nextPassword: string, request: Request) {
    this.ensurePassword(nextPassword);
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: userId } });
    if (!(await verifyPassword(currentPassword, user.passwordHash))) {
      throw new UnauthorizedException("The current password is incorrect.");
    }
    await this.prisma.user.update({
      where: { id: userId },
      data: { passwordHash: await hashPassword(nextPassword) },
    });
    await this.sessions.endAll(userId);
    await new Promise<void>((resolve) => request.session.destroy(() => resolve()));
    await this.audit.record({
      actorId: userId,
      action: "auth.password_changed",
      resourceType: "user",
      resourceId: userId,
    });
    return { message: "Password updated. Sign in again.", data: { updated: true } };
  }

  async requestPasswordReset(email: string) {
    const user = await this.prisma.user.findUnique({ where: { email: email.toLowerCase() } });
    if (user && user.status === AccountStatus.ACTIVE) {
      const state = await this.limits.hit(`reset-account:${user.id}`, RESET_ACCOUNT);
      if (state.allowed) {
        const token = newToken();
        await this.prisma.passwordReset.create({
          data: {
            userId: user.id,
            tokenHash: hashToken(token),
            expiresAt: new Date(Date.now() + RESET_MINUTES * 60 * 1000),
          },
        });
        // The link carries the token in the fragment, which browsers do not send to servers or in referrers.
        const link = new URL(`/reset-password#token=${token}`, this.appUrl).toString();
        try {
          await this.mail.queue(user.email, { name: "password_reset", firstName: user.firstName, link, minutes: RESET_MINUTES });
        } catch (error) {
          // The answer must not differ for people with an account, so a failure here is logged and not shown.
          this.logger.error(`Could not queue a password reset email: ${error instanceof Error ? error.message : "unknown error"}`);
        }
        await this.audit.record({ actorId: user.id, action: "auth.password_reset_requested", resourceType: "user", resourceId: user.id });
      }
    }
    return {
      message: "If an active account exists for that email, password reset instructions have been sent.",
      data: { accepted: true },
    };
  }

  async confirmPasswordReset(token: string, nextPassword: string) {
    this.ensurePassword(nextPassword);
    const reset = await this.prisma.passwordReset.findUnique({ where: { tokenHash: hashToken(token) } });
    if (!reset || reset.usedAt || reset.expiresAt.getTime() < Date.now()) {
      throw new UnprocessableEntityException("The reset token is invalid or has expired.");
    }
    await this.prisma.$transaction([
      this.prisma.user.update({
        where: { id: reset.userId },
        data: { passwordHash: await hashPassword(nextPassword) },
      }),
      this.prisma.passwordReset.update({ where: { id: reset.id }, data: { usedAt: new Date() } }),
    ]);
    await this.sessions.endAll(reset.userId);
    await this.audit.record({
      actorId: reset.userId,
      action: "auth.password_reset",
      resourceType: "user",
      resourceId: reset.userId,
    });
    return { message: "Password reset. You can sign in.", data: { updated: true } };
  }

  private ensurePassword(password: string): void {
    const errors = passwordErrors(password);
    if (errors.length > 0) {
      throw new UnprocessableEntityException({ message: "Validation failed.", errors: { password: errors } });
    }
  }
}

function profile(user: {
  id: string;
  email: string;
  firstName: string;
  lastName: string;
  status: AccountStatus;
  timezone: string;
}) {
  return {
    id: user.id,
    email: user.email,
    firstName: user.firstName,
    lastName: user.lastName,
    status: user.status,
    timezone: user.timezone,
  };
}

function regenerate(request: Request): Promise<void> {
  return new Promise((resolve, reject) => {
    request.session.regenerate((error) => (error ? reject(error) : resolve()));
  });
}
