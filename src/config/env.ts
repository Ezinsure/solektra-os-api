import { config as loadDotenv } from "dotenv";
import { z } from "zod";

loadDotenv();

const schema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().int().positive().default(3000),
  DATABASE_URL: z.string().min(1),
  TEST_DATABASE_URL: z.string().min(1).optional(),
  FRONTEND_ORIGIN: z.string().url().default("http://localhost:5173"),
  SESSION_SECRET: z.string().min(32),
  SESSION_COOKIE_NAME: z.string().min(1).default("solektra.sid"),
  /** A session ends after this many minutes without a request. */
  SESSION_IDLE_MINUTES: z.coerce.number().int().min(1).max(480).default(30),
  /** A session ends this many hours after sign-in, however active it is. */
  SESSION_ABSOLUTE_HOURS: z.coerce.number().int().min(1).max(72).default(8),
  /** How many reverse proxies sit in front of the server. Needed for the real client address. */
  TRUST_PROXY: z.coerce.number().int().min(0).max(5).default(0),
  /** Resend API key. Without it, email is written to the server log (recipient and subject only) and not sent. */
  RESEND_API_KEY: z.string().min(1).optional(),
  /** The sender shown on email, for example "Solektra OS <no-reply@example.com>". Must be on a domain verified with Resend. */
  MAIL_FROM: z.string().min(3).default("Solektra OS <no-reply@localhost>"),
  /** The address of the web application, used for links in email. Defaults to the frontend origin. */
  APP_URL: z.string().url().optional(),
  /** Local development only: also write the text of unsent email to the log. Refused in production. */
  MAIL_LOG_BODY: z
    .enum(["true", "false"])
    .default("false")
    .transform((value) => value === "true"),
  /** Runs background jobs inside this server. Off by default in tests, which run jobs themselves. */
  JOBS_AUTORUN: z
    .enum(["true", "false"])
    .optional()
    .transform((value) => (value === undefined ? undefined : value === "true")),
  /** local (default) keeps files on disk. s3 is reserved for production object storage; see DEPLOYMENT.md. */
  FILE_STORAGE: z.enum(["local", "s3"]).default("local"),
  FILE_S3_BUCKET: z.string().min(1).optional(),
  FILE_S3_REGION: z.string().min(1).optional(),
  DEFAULT_TIMEZONE: z.string().min(1).default("Africa/Kigali"),
  ORGANIZATION_NAME: z.string().min(1).default("Solektra Rwanda"),
});

export type AppEnv = z.infer<typeof schema>;

const PLACEHOLDER_SECRET = "replace-with-a-random-string-at-least-32-characters";

export function loadEnv(source: NodeJS.ProcessEnv = process.env): AppEnv {
  const parsed = schema.safeParse(source);
  if (!parsed.success) {
    const details = parsed.error.issues
      .map((issue) => `${issue.path.join(".") || "environment"}: ${issue.message}`)
      .join("; ");
    throw new Error(`Invalid environment configuration: ${details}`);
  }

  if (parsed.data.NODE_ENV === "production" && parsed.data.SESSION_SECRET === PLACEHOLDER_SECRET) {
    throw new Error("SESSION_SECRET must be replaced before production use.");
  }

  if (parsed.data.NODE_ENV === "production" && parsed.data.MAIL_LOG_BODY) {
    throw new Error("MAIL_LOG_BODY must not be enabled in production.");
  }

  return parsed.data;
}
