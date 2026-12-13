import { Logger } from "@nestjs/common";
import { PermanentJobError } from "../jobs/jobs.service";

export interface MailMessage {
  to: string;
  subject: string;
  text: string;
  html: string;
}

/** Sends one message. Throws to ask for a retry, or throws `PermanentJobError` when a retry cannot help. */
export interface MailTransport {
  send(message: MailMessage): Promise<{ id: string | null }>;
}

export const MAIL_TRANSPORT = Symbol("MAIL_TRANSPORT");

type Fetch = typeof fetch;

/** Sends through Resend. The key is only ever used in the Authorization header. */
export class ResendTransport implements MailTransport {
  constructor(
    private readonly apiKey: string,
    private readonly from: string,
    private readonly fetchImpl: Fetch = fetch,
  ) {}

  async send(message: MailMessage): Promise<{ id: string | null }> {
    let response: Response;
    try {
      response = await this.fetchImpl("https://api.resend.com/emails", {
        method: "POST",
        headers: { Authorization: `Bearer ${this.apiKey}`, "Content-Type": "application/json" },
        body: JSON.stringify({ from: this.from, to: [message.to], subject: message.subject, text: message.text, html: message.html }),
        signal: AbortSignal.timeout(15_000),
      });
    } catch (error) {
      throw new Error(`The mail provider could not be reached: ${error instanceof Error ? error.name : "unknown error"}.`);
    }
    if (response.ok) {
      const body = (await response.json().catch(() => ({}))) as { id?: unknown };
      return { id: typeof body.id === "string" ? body.id : null };
    }
    const detail = await providerMessage(response);
    const text = `The mail provider answered ${response.status}${detail ? `: ${detail}` : "."}`;
    // Rate limits and provider outages pass. A rejected request, such as an unverified domain or an invalid address, will not.
    if (response.status === 429 || response.status >= 500) throw new Error(text);
    throw new PermanentJobError(text);
  }
}

async function providerMessage(response: Response): Promise<string> {
  const body = (await response.json().catch(() => null)) as { message?: unknown } | null;
  return typeof body?.message === "string" ? body.message.slice(0, 200) : "";
}

/**
 * Used when no API key is set. It records that a message would have been sent, with the recipient and
 * subject, and never the body, which can hold a reset link. `logBody` is for local development only.
 */
export class LogTransport implements MailTransport {
  private readonly logger = new Logger("Mail");

  constructor(private readonly logBody = false) {}

  send(message: MailMessage): Promise<{ id: string | null }> {
    this.logger.log(`Email not sent (no RESEND_API_KEY). To: ${message.to}. Subject: ${message.subject}`);
    if (this.logBody) this.logger.log(`Body:\n${message.text}`);
    return Promise.resolve({ id: null });
  }
}
