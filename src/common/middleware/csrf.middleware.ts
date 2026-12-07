import { timingSafeEqual } from "crypto";
import { NextFunction, Request, Response } from "express";

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

export function csrfMiddleware(request: Request, response: Response, next: NextFunction): void {
  if (SAFE_METHODS.has(request.method)) {
    next();
    return;
  }

  const provided = request.get("x-csrf-token") ?? "";
  const expected = request.session?.csrfToken ?? "";
  if (!provided || !expected || !tokensMatch(provided, expected)) {
    response.status(403).json({
      success: false,
      message: "CSRF validation failed.",
    });
    return;
  }

  next();
}

function tokensMatch(provided: string, expected: string): boolean {
  const left = Buffer.from(provided);
  const right = Buffer.from(expected);
  if (left.length !== right.length) {
    return false;
  }
  return timingSafeEqual(left, right);
}
