import { Body, Controller, Delete, Get, HttpCode, Param, Post, Req } from "@nestjs/common";
import { Request } from "express";
import { Public, RateLimit } from "../access/auth.decorators";
import { AuthService } from "./auth.service";
import { LoginDto, PasswordChangeDto, PasswordResetConfirmDto, PasswordResetRequestDto } from "./auth.dto";
import { SessionsService } from "./sessions.service";

const HOUR = 60 * 60_000;

@Controller("auth")
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly sessions: SessionsService,
  ) {}

  @Public()
  @Post("login")
  login(@Body() body: LoginDto, @Req() request: Request) {
    return this.auth.login(body.email, body.password, request);
  }

  @Post("logout")
  logout(@Req() request: Request) {
    return this.auth.logout(request);
  }

  @Post("logout-all")
  @HttpCode(200)
  logoutEverywhere(@Req() request: Request) {
    return this.auth.logoutEverywhere(request);
  }

  @Get("me")
  me(@Req() request: Request) {
    return this.auth.me(request.currentUser!.id, request);
  }

  @Post("session/extend")
  @HttpCode(200)
  extend(@Req() request: Request) {
    return this.auth.extend(request);
  }

  @Get("sessions")
  listSessions(@Req() request: Request) {
    return this.sessions.list(request.currentUser!.id, request.sessionID);
  }

  @Post("sessions/end-others")
  @HttpCode(200)
  endOthers(@Req() request: Request) {
    return this.sessions.endOthers(request.currentUser!.id, request.sessionID);
  }

  @Delete("sessions/:handle")
  async endSession(@Req() request: Request, @Param("handle") handle: string) {
    const result = await this.sessions.end(request.currentUser!.id, handle.slice(0, 64), request.sessionID);
    if (result.data.current) await new Promise<void>((resolve) => request.session.destroy(() => resolve()));
    return result;
  }

  @Post("password")
  changePassword(@Body() body: PasswordChangeDto, @Req() request: Request) {
    return this.auth.changePassword(request.currentUser!.id, body.currentPassword, body.newPassword, request);
  }

  @Public()
  @RateLimit({ bucket: "password-reset", limit: 10, windowMs: HOUR })
  @Post("password-reset")
  requestReset(@Body() body: PasswordResetRequestDto) {
    return this.auth.requestPasswordReset(body.email);
  }

  @Public()
  @RateLimit({ bucket: "password-reset-confirm", limit: 10, windowMs: HOUR })
  @Post("password-reset/confirm")
  confirmReset(@Body() body: PasswordResetConfirmDto) {
    return this.auth.confirmPasswordReset(body.token, body.newPassword);
  }
}
