import { Global, Module } from "@nestjs/common";
import { PrismaSessionStore } from "./prisma-session.store";
import { PrismaService } from "./prisma.service";

@Global()
@Module({
  providers: [PrismaService, PrismaSessionStore],
  exports: [PrismaService, PrismaSessionStore],
})
export class PrismaModule {}
