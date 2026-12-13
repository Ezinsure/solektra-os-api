import { Module } from "@nestjs/common";
import { APP_GUARD } from "@nestjs/core";
import { AccessService } from "./access/access.service";
import { PermissionGuard } from "./access/permission.guard";
import { SessionAuthGuard } from "./access/session-auth.guard";
import { AuditService } from "./audit/audit.service";
import { AuthController } from "./auth/auth.controller";
import { AuthService } from "./auth/auth.service";
import { SessionsService } from "./auth/sessions.service";
import { RateLimitGuard } from "./access/rate-limit.guard";
import { RateLimitService } from "./security/rate-limit.service";
import { OrganizationController } from "./organization/organization.controller";
import { OrganizationService } from "./organization/organization.service";
import { FoundationSeed } from "./seed/foundation.seed";
import { UsersController } from "./users/users.controller";
import { UsersService } from "./users/users.service";

@Module({
  controllers: [AuthController, UsersController, OrganizationController],
  providers: [
    AccessService,
    AuditService,
    AuthService,
    SessionsService,
    RateLimitService,
    UsersService,
    OrganizationService,
    FoundationSeed,
    { provide: APP_GUARD, useClass: SessionAuthGuard },
    { provide: APP_GUARD, useClass: PermissionGuard },
    { provide: APP_GUARD, useClass: RateLimitGuard },
  ],
  exports: [AccessService, AuditService, FoundationSeed, RateLimitService, SessionsService],
})
export class PlatformModule {}
