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

  return parsed.data;
}
