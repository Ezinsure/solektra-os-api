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

    response.status(status).json(body);
  }

  private toStatus(exception: unknown): number {
    if (exception instanceof HttpException) {
      return exception.getStatus();
    }
    if (exception instanceof Prisma.PrismaClientKnownRequestError && exception.code === "P2002") {
      return HttpStatus.CONFLICT;
    }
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

    return { success: false, message: "An unexpected error occurred." };
  }
}
