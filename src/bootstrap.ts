import { INestApplication, UnprocessableEntityException, ValidationPipe } from "@nestjs/common";
import { NestExpressApplication } from "@nestjs/platform-express";
import compression from "compression";
import cookieParser from "cookie-parser";
import { NextFunction, Request, Response } from "express";
import session from "express-session";
import helmet from "helmet";
import { csrfMiddleware } from "./common/middleware/csrf.middleware";
import { AppConfig } from "./config/app-config.service";
import { PrismaSessionStore } from "./database/prisma-session.store";
import { SESSION_EXPIRES_HEADER } from "./platform/access/session-auth.guard";

/** The largest JSON body accepted. Meeting summaries are the biggest legitimate payload. */
export const BODY_LIMIT = "512kb";

/**
 * This server returns JSON and downloads only, so its policy allows nothing: no scripts, styles,
 * images, frames, or connections, and no embedding. It applies in every environment.
 */
export const API_CSP = {
  useDefaults: false,
  directives: {
    defaultSrc: ["'none'"],
    frameAncestors: ["'none'"],
    baseUri: ["'none'"],
    formAction: ["'none'"],
  },
};

/** Responses carry personal or session data. Browsers and shared caches must not keep them. */
export function noStore(_request: Request, response: Response, next: NextFunction): void {
  response.setHeader("Cache-Control", "no-store");
  response.setHeader("Pragma", "no-cache");
  response.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=(), payment=(), usb=()");
  next();
}

export function configureApp(app: INestApplication): void {
  const config = app.get(AppConfig);
  const store = app.get(PrismaSessionStore);
  const env = config.env;

  const express = app as NestExpressApplication;
  if (env.TRUST_PROXY > 0) express.set("trust proxy", env.TRUST_PROXY);
  express.disable("x-powered-by");
  express.useBodyParser("json", { limit: BODY_LIMIT });
  express.useBodyParser("urlencoded", { limit: BODY_LIMIT, extended: true });
  // Gzip (and brotli when the client asks and Node supports it) for JSON and other compressible bodies.
  express.use(compression({ threshold: 1024 }));

  app.setGlobalPrefix("api/v1");
  app.use(
    helmet({
      contentSecurityPolicy: API_CSP,
      crossOriginResourcePolicy: { policy: "same-site" },
      referrerPolicy: { policy: "no-referrer" },
      strictTransportSecurity: env.NODE_ENV === "production" ? { maxAge: 31_536_000, includeSubDomains: true } : false,
    }),
    noStore,
  );
  app.enableCors({
    origin: env.FRONTEND_ORIGIN,
    credentials: true,
    exposedHeaders: [SESSION_EXPIRES_HEADER, "Retry-After"],
  });
  app.use(cookieParser());
  app.use(
    session({
      store,
      name: env.SESSION_COOKIE_NAME,
      secret: env.SESSION_SECRET,
      resave: false,
      saveUninitialized: false,
      rolling: false,
      cookie: {
        httpOnly: true,
        secure: env.NODE_ENV === "production",
        sameSite: "lax",
        // The absolute lifetime. The inactivity limit is enforced on the server (see session-policy.ts).
        maxAge: env.SESSION_ABSOLUTE_HOURS * 60 * 60 * 1000,
      },
    }),
  );
  app.use(csrfMiddleware);
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
      exceptionFactory: (errors) => {
        const formatted: Record<string, string[]> = {};
        for (const error of errors) {
          const messages = Object.values(error.constraints ?? {});
          formatted[error.property] = messages.length > 0 ? messages : ["Invalid value."];
        }
        return new UnprocessableEntityException({
          message: "Validation failed.",
          errors: formatted,
        });
      },
    }),
  );
}
