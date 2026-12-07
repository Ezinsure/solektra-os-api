import { csrfMiddleware } from "./csrf.middleware";
import { NextFunction, Request, Response } from "express";

function mockResponse() {
  const response = {
    statusCode: 200,
    body: undefined as unknown,
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    json(payload: unknown) {
      this.body = payload;
      return this;
    },
  };
  return response;
}

describe("csrfMiddleware", () => {
  it("allows safe methods without a token", () => {
    const next = vi.fn();
    const request = { method: "GET", get: () => undefined, session: {} } as unknown as Request;
    csrfMiddleware(request, mockResponse() as unknown as Response, next as NextFunction);
    expect(next).toHaveBeenCalled();
  });

  it("rejects mismatched tokens", () => {
    const next = vi.fn();
    const response = mockResponse();
    const request = {
      method: "POST",
      get: () => "abc",
      session: { csrfToken: "different-token-value" },
    } as unknown as Request;
    csrfMiddleware(request, response as unknown as Response, next as NextFunction);
    expect(next).not.toHaveBeenCalled();
    expect(response.statusCode).toBe(403);
    expect(response.body).toEqual({ success: false, message: "CSRF validation failed." });
  });

  it("accepts a matching token", () => {
    const next = vi.fn();
    const token = "a".repeat(32);
    const request = {
      method: "POST",
      get: () => token,
      session: { csrfToken: token },
    } as unknown as Request;
    csrfMiddleware(request, mockResponse() as unknown as Response, next as NextFunction);
    expect(next).toHaveBeenCalled();
  });
});
