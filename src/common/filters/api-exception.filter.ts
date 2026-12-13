import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { Request, Response } from "express";

interface ErrorBody {
  success: false;
  message: string;
  errors?: Record<string, string[]>;
  code?: string;
  data?: unknown;
}

@Catch()
export class ApiExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(ApiExceptionFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const response = host.switchToHttp().getResponse<Response>();
    const request = host.switchToHttp().getRequest<Request>();

    const body = this.toBody(exception);
    const status = this.toStatus(exception);

    if (status >= 500) {
      this.logger.error(
        `${request.method} ${request.originalUrl} failed`,
        exception instanceof Error ? exception.stack : undefined,
      );
    }

    if (status === HttpStatus.TOO_MANY_REQUESTS) {
      const retry = (body.data as { retryAfterSeconds?: number } | undefined)?.retryAfterSeconds;
      if (typeof retry === "number") response.setHeader("Retry-After", String(retry));
    }

    response.status(status).json(body);
  }

  private toStatus(exception: unknown): number {
    if (exception instanceof HttpException) {
      return exception.getStatus();
    }
    if (exception instanceof Prisma.PrismaClientKnownRequestError && exception.code === "P2002") {
      return HttpStatus.CONFLICT;
    }
    const parser = parserError(exception);
    if (parser) return parser.status;
    return HttpStatus.INTERNAL_SERVER_ERROR;
  }

  private toBody(exception: unknown): ErrorBody {
    if (exception instanceof HttpException) {
      const raw = exception.getResponse();
      if (typeof raw === "string") {
        return { success: false, message: raw };
      }
      if (typeof raw === "object" && raw !== null) {
        const record = raw as { message?: unknown; errors?: Record<string, string[]>; code?: string; data?: unknown };
        if (record.errors) {
          return {
            success: false,
            message: typeof record.message === "string" ? record.message : "Validation failed.",
            errors: record.errors,
          };
        }
        if (Array.isArray(record.message)) {
          return {
            success: false,
            message: "Validation failed.",
            errors: { request: record.message.map(String) },
          };
        }
        return {
          success: false,
          message: typeof record.message === "string" ? record.message : "Request failed.",
          ...(typeof record.code === "string" ? { code: record.code } : {}),
          ...(record.data !== undefined ? { data: record.data } : {}),
        };
      }
    }

    if (exception instanceof Prisma.PrismaClientKnownRequestError && exception.code === "P2002") {
      return { success: false, message: "A record with these details already exists." };
    }

    const parser = parserError(exception);
    if (parser) return { success: false, message: parser.message };
    return { success: false, message: "An unexpected error occurred." };
  }
}

/** Errors raised by the body parser, such as a body that is too large or not valid JSON. They are the caller's mistake, not a server fault. */
function parserError(exception: unknown): { status: number; message: string } | null {
  if (typeof exception !== "object" || exception === null) return null;
  const { status, type } = exception as { status?: unknown; type?: unknown };
  if (typeof status !== "number" || status < 400 || status > 499 || typeof type !== "string") return null;
  if (type === "entity.too.large") return { status: 413, message: "The request is too large." };
  if (type === "entity.parse.failed") return { status: 400, message: "The request body is not valid JSON." };
  return { status, message: "The request could not be read." };
}
