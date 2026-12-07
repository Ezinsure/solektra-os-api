import { HttpException, HttpStatus, Injectable, UnauthorizedException, UnprocessableEntityException } from "@nestjs/common";
import { AccountStatus } from "@prisma/client";
import { Request } from "express";
import { PrismaService } from "../../database/prisma.service";
import { hashPassword, hashToken, newToken, passwordErrors, verifyPassword } from "../security/password";
import { AuditService } from "../audit/audit.service";

@Injectable()
export class LoginThrottle {
  private readonly attempts = new Map<string, number[]>();
  private readonly limit = 5;
  private readonly windowMs = 15 * 60 * 1000;

  assertAllowed(key: string): void {
    const recent = this.recent(key);
    if (recent.length >= this.limit) {
      throw new HttpException("Too many sign-in attempts. Try again later.", HttpStatus.TOO_MANY_REQUESTS);
    }
  }

  recordFailure(key: string): void {
    this.attempts.set(key, [...this.recent(key), Date.now()]);
  }

  clear(key: string): void {
    this.attempts.delete(key);
  }

  private recent(key: string): number[] {
    const now = Date.now();
    return (this.attempts.get(key) ?? []).filter((timestamp) => now - timestamp < this.windowMs);
  }
}

@Injectable()
export class AuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly throttle: LoginThrottle,
  ) {}

  async login(email: string, password: string, request: Request) {
    const key = `${request.ip}:${email.toLowerCase()}`;
    this.throttle.assertAllowed(key);
    const user = await this.prisma.user.findUnique({ where: { email: email.toLowerCase() } });
    const valid = user ? await verifyPassword(password, user.passwordHash) : false;
    if (!user || !valid || user.status !== AccountStatus.ACTIVE) {
      this.throttle.recordFailure(key);
      throw new UnauthorizedException("The email or password is incorrect.");
    }
    this.throttle.clear(key);
    await regenerate(request);
    request.session.userId = user.id;
    request.session.csrfToken = newToken();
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

  async me(userId: string) {
    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: userId },
      include: {
        departmentMemberships: { include: { department: true } },
        teamMemberships: { include: { team: true } },
        roleAssignments: { include: { role: true, department: true, team: true } },
      },
    });
    const permissions = await this.prisma.userRole.findMany({
      where: { userId },
      include: { role: { include: { permissions: { include: { permission: true } } } } },
    });
    const grants = permissions.flatMap((assignment) =>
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
      },
    };
  }

  async changePassword(userId: string, currentPassword: string, nextPassword: string) {
    this.ensurePassword(nextPassword);
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: userId } });
    if (!(await verifyPassword(currentPassword, user.passwordHash))) {
      throw new UnauthorizedException("The current password is incorrect.");
    }
    await this.prisma.user.update({
      where: { id: userId },
      data: { passwordHash: await hashPassword(nextPassword) },
    });
    await this.prisma.session.deleteMany({ where: { userId } });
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
      const token = newToken();
      await this.prisma.passwordReset.create({
        data: {
          userId: user.id,
          tokenHash: hashToken(token),
          expiresAt: new Date(Date.now() + 30 * 60 * 1000),
        },
      });
      await this.prisma.mailOutbox.create({
        data: {
          toEmail: user.email,
          subject: "Reset your Solektra OS password",
          body: `Use this time-limited reset token: ${token}`,
        },
      });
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
      this.prisma.session.deleteMany({ where: { userId: reset.userId } }),
    ]);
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
