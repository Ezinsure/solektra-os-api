import { NestFactory } from "@nestjs/core";
import { AppModule } from "../src/app.module";
import { PrismaService } from "../src/database/prisma.service";

process.env.JOBS_AUTORUN = "false";
const app = await NestFactory.create(AppModule, { logger: ["error", "warn", "log"], abortOnError: false });
await app.init();
const prisma = app.get(PrismaService);
const keys = await prisma.permission.findMany({
  where: { key: { in: ["sprints.manage", "performance.view"] } },
  select: { key: true },
});
console.log("PERMISSIONS:" + keys.map((k) => k.key).sort().join(","));
const grants = await prisma.rolePermission.count({
  where: { permission: { key: { in: ["sprints.manage", "performance.view"] } } },
});
console.log("ROLE_GRANTS:" + grants);
await app.close();
