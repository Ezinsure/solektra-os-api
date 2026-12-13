import { Inject, Injectable, Logger, OnModuleInit } from "@nestjs/common";
import { PrismaService } from "../database/prisma.service";
import { JobContext, JobsService, PermanentJobError } from "../jobs/jobs.service";
import { MAIL_TRANSPORT, MailTransport } from "./mail.transport";
import { MailTemplate, renderMail } from "./mail.templates";

interface SendPayload {
  outboxId: string;
  to: string;
  subject: string;
  text: string;
  html: string;
}

export const SEND_JOB = "email.send";

/**
 * Queues email. Nothing here sends during a request: the message is written down and a job sends it,
 * so a slow or failing provider never slows or fails the action that caused the email.
 */
@Injectable()
export class MailService implements OnModuleInit {
  private readonly logger = new Logger(MailService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly jobs: JobsService,
    @Inject(MAIL_TRANSPORT) private readonly transport: MailTransport,
  ) {}

  onModuleInit(): void {
    // The job holds the rendered message, which can contain a reset link, so it is emptied once the job ends.
    this.jobs.register<SendPayload>(SEND_JOB, (payload, job) => this.deliver(payload, job), { scrubPayload: true });
  }

  async queue(to: string, template: MailTemplate): Promise<string> {
    const rendered = renderMail(template);
    const outbox = await this.prisma.mailOutbox.create({
      data: {
        toEmail: to,
        subject: rendered.subject,
        body: rendered.secret ? "[This message contains a secret link. The text is not kept.]" : rendered.text,
        template: template.name,
        status: "queued",
      },
      select: { id: true },
    });
    const payload: SendPayload = { outboxId: outbox.id, to, subject: rendered.subject, text: rendered.text, html: rendered.html };
    await this.jobs.enqueue(SEND_JOB, payload);
    return outbox.id;
  }

  private async deliver(payload: SendPayload, job: JobContext): Promise<void> {
    try {
      const result = await this.transport.send({ to: payload.to, subject: payload.subject, text: payload.text, html: payload.html });
      await this.prisma.mailOutbox.update({
        where: { id: payload.outboxId },
        data: { status: "sent", sentAt: new Date(), providerId: result.id, lastError: null },
      });
    } catch (error) {
      const message = (error instanceof Error ? error.message : String(error)).slice(0, 500);
      const permanent = error instanceof PermanentJobError;
      await this.prisma.mailOutbox
        .update({
          where: { id: payload.outboxId },
          data: { status: permanent || job.final ? "failed" : "queued", lastError: message },
        })
        .catch((updateError: unknown) => this.logger.warn(`Could not record a mail failure: ${updateError instanceof Error ? updateError.message : "unknown"}`));
      throw error;
    }
  }
}
