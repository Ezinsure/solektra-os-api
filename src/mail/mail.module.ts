import { Global, Logger, Module } from "@nestjs/common";
import { AppConfig } from "../config/app-config.service";
import { MAIL_TRANSPORT, LogTransport, ResendTransport } from "./mail.transport";
import { MailService } from "./mail.service";

@Global()
@Module({
  providers: [
    MailService,
    {
      provide: MAIL_TRANSPORT,
      inject: [AppConfig],
      useFactory: (config: AppConfig) => {
        const { RESEND_API_KEY, MAIL_FROM, MAIL_LOG_BODY } = config.env;
        if (!RESEND_API_KEY && config.env.NODE_ENV === "production") {
          new Logger("Mail").warn("RESEND_API_KEY is not set. Email, including password reset, will not be delivered.");
        }
        return RESEND_API_KEY ? new ResendTransport(RESEND_API_KEY, MAIL_FROM) : new LogTransport(MAIL_LOG_BODY);
      },
    },
  ],
  exports: [MailService],
})
export class MailModule {}
