import { Module } from "@nestjs/common";
import { APP_FILTER, APP_INTERCEPTOR } from "@nestjs/core";
import { AuthModule } from "./auth/auth.module";
import { ApiExceptionFilter } from "./common/filters/api-exception.filter";
import { ResponseInterceptor } from "./common/interceptors/response.interceptor";
import { ConfigModule } from "./config/config.module";
import { PrismaModule } from "./database/prisma.module";
import { EngineeringModule } from "./engineering/engineering.module";
import { JobsModule } from "./jobs/jobs.module";
import { MailModule } from "./mail/mail.module";
import { MeetingsModule } from "./meetings/meetings.module";
import { NotificationsModule } from "./notifications/notifications.module";
import { ReportingModule } from "./reporting/reporting.module";
import { WorkspaceModule } from "./workspace/workspace.module";
import { HealthModule } from "./health/health.module";
import { PlatformModule } from "./platform/platform.module";

@Module({
  imports: [ConfigModule, PrismaModule, JobsModule, MailModule, HealthModule, AuthModule, PlatformModule, NotificationsModule, MeetingsModule, EngineeringModule, ReportingModule, WorkspaceModule],
  providers: [
    { provide: APP_FILTER, useClass: ApiExceptionFilter },
    { provide: APP_INTERCEPTOR, useClass: ResponseInterceptor },
  ],
})
export class AppModule {}
