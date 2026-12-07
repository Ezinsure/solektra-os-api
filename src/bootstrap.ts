import { INestApplication, UnprocessableEntityException, ValidationPipe } from "@nestjs/common";
import cookieParser from "cookie-parser";
import session from "express-session";
import helmet from "helmet";
import { csrfMiddleware } from "./common/middleware/csrf.middleware";
import { AppConfig } from "./config/app-config.service";
import { PrismaService } from "./database/prisma.service";
import { PrismaSessionStore } from "./database/prisma-session.store";

export function configureApp(app: INestApplication): void {
  const config = app.get(AppConfig);
  const prisma = app.get(PrismaService);
  const env = config.env;

  app.setGlobalPrefix("api/v1");
  app.use(
    helmet({
      contentSecurityPolicy: env.NODE_ENV === "production",
    }),
  );
  app.enableCors({
    origin: env.FRONTEND_ORIGIN,
    credentials: true,
  });
  app.use(cookieParser());
  app.use(
    session({
      store: new PrismaSessionStore(prisma),
      name: env.SESSION_COOKIE_NAME,
      secret: env.SESSION_SECRET,
      resave: false,
      saveUninitialized: false,
      rolling: false,
      cookie: {
        httpOnly: true,
        secure: env.NODE_ENV === "production",
        sameSite: "lax",
        maxAge: 8 * 60 * 60 * 1000,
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
