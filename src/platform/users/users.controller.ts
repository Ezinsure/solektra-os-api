import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post, Query, Req } from "@nestjs/common";
import { Request } from "express";
import { RequirePermission } from "../access/auth.decorators";
import { SaveUserDto, UserQueryDto } from "./users.dto";
import { UsersService } from "./users.service";

@Controller("users")
export class UsersController {
  constructor(private readonly users: UsersService) {}

  @RequirePermission("users.view")
  @Get()
  list(@Req() request: Request, @Query() query: UserQueryDto) {
    return this.users.list(request.currentUser!.id, query);
  }

  @RequirePermission("users.view")
  @Get(":id")
  get(@Req() request: Request, @Param("id", ParseUUIDPipe) id: string) {
    return this.users.get(request.currentUser!.id, id);
  }

  @RequirePermission("users.create")
  @Post()
  create(@Req() request: Request, @Body() body: SaveUserDto) {
    return this.users.create(request.currentUser!.id, body);
  }

  @RequirePermission("users.update")
  @Patch(":id")
  update(@Req() request: Request, @Param("id", ParseUUIDPipe) id: string, @Body() body: SaveUserDto) {
    return this.users.update(request.currentUser!.id, id, body);
  }

  @RequirePermission("users.deactivate")
  @Post(":id/deactivate")
  deactivate(@Req() request: Request, @Param("id", ParseUUIDPipe) id: string) {
    return this.users.deactivate(request.currentUser!.id, id);
  }

  @RequirePermission("users.deactivate")
  @Post(":id/reactivate")
  reactivate(@Req() request: Request, @Param("id", ParseUUIDPipe) id: string) {
    return this.users.reactivate(request.currentUser!.id, id);
  }

  @RequirePermission("users.delete")
  @Delete(":id")
  remove(@Req() request: Request, @Param("id", ParseUUIDPipe) id: string) {
    return this.users.remove(request.currentUser!.id, id);
  }
}
