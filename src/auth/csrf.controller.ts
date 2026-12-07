import { randomBytes } from "crypto";
import { Controller, Get, Req } from "@nestjs/common";
import { Request } from "express";

@Controller("auth")
export class CsrfController {
  @Get("csrf")
  issue(@Req() request: Request) {
    if (!request.session.csrfToken) {
      request.session.csrfToken = randomBytes(32).toString("hex");
    }

    return {
      message: "CSRF token issued.",
      data: { csrfToken: request.session.csrfToken },
    };
  }
}
