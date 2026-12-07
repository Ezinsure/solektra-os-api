import { CallHandler, ExecutionContext, Injectable, NestInterceptor, StreamableFile } from "@nestjs/common";
import { Observable, map } from "rxjs";

export interface ApiSuccess<T> {
  success: true;
  message: string;
  data: T;
  pagination?: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
  };
}

interface WrappedPayload<T> {
  message?: string;
  data: T;
  pagination?: ApiSuccess<T>["pagination"];
}

@Injectable()
export class ResponseInterceptor implements NestInterceptor {
  intercept(_context: ExecutionContext, next: CallHandler): Observable<unknown> {
    return next.handle().pipe(
      map((payload: unknown) => {
        if (payload instanceof StreamableFile || this.isAlreadyWrapped(payload)) {
          return payload;
        }
        if (this.isWrappedPayload(payload)) {
          return {
            success: true,
            message: payload.message ?? "Request completed successfully.",
            data: payload.data,
            ...(payload.pagination ? { pagination: payload.pagination } : {}),
          };
        }
        return {
          success: true,
          message: "Request completed successfully.",
          data: payload ?? null,
        };
      }),
    );
  }

  private isAlreadyWrapped(payload: unknown): payload is { success: boolean } {
    return typeof payload === "object" && payload !== null && "success" in payload;
  }

  private isWrappedPayload(payload: unknown): payload is WrappedPayload<unknown> {
    return typeof payload === "object" && payload !== null && "data" in payload;
  }
}
