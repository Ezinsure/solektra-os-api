import { IsEmail, IsString, MaxLength, MinLength } from "class-validator";

/** Long passwords are accepted, but unbounded ones would make hashing a way to tie up the server. */
export const PASSWORD_MAX = 128;

export class LoginDto {
  @IsEmail()
  @MaxLength(254)
  email!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(PASSWORD_MAX)
  password!: string;
}

export class PasswordChangeDto {
  @IsString()
  @MinLength(1)
  @MaxLength(PASSWORD_MAX)
  currentPassword!: string;

  @IsString()
  @MinLength(10)
  @MaxLength(PASSWORD_MAX)
  newPassword!: string;
}

export class PasswordResetRequestDto {
  @IsEmail()
  @MaxLength(254)
  email!: string;
}

export class PasswordResetConfirmDto {
  @IsString()
  @MinLength(20)
  @MaxLength(200)
  token!: string;

  @IsString()
  @MinLength(10)
  @MaxLength(PASSWORD_MAX)
  newPassword!: string;
}
