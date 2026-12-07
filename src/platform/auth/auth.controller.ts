import { Body, Controller, Get, Post, Req } from "@nestjs/common";
import { Request } from "express";
import { Public } from "../access/auth.decorators";
import { AuthService } from "./auth.service";
import { LoginDto, PasswordChangeDto, PasswordResetConfirmDto, PasswordResetRequestDto } from "./auth.dto";

@Controller("auth")
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  @Public()
  @Post("login")
  login(@Body() body: LoginDto, @Req() request: Request) {
    return this.auth.login(body.email, body.password, request);
  }

  @Post("logout")
  logout(@Req() request: Request) {
    return this.auth.logout(request);
  }

  @Get("me")
  me(@Req() request: Request) {
    return this.auth.me(request.currentUser!.id);
  }

  @Post("password")
  changePassword(@Body() body: PasswordChangeDto, @Req() request: Request) {
    return this.auth.changePassword(request.currentUser!.id, body.currentPassword, body.newPassword);
  }

  @Public()
  @Post("password-reset")
  requestReset(@Body() body: PasswordResetRequestDto) {
    return this.auth.requestPasswordReset(body.email);
  }

  @Public()
  @Post("password-reset/confirm")
  confirmReset(@Body() body: PasswordResetConfirmDto) {
    return this.auth.confirmPasswordReset(body.token, body.newPassword);
  }
}
