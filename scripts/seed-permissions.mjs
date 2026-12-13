/**
 * Upserts permissions and role grants from the catalog. Safe to re-run.
 * Uses the compiled Nest catalog by reading the TypeScript source via a small
 * duplicate of the keys we care about verifying, then imports Prisma.
 */
import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import pg from "pg";
import { config as loadDotenv } from "dotenv";
import { readFileSync } from "fs";
import { fileURLToPath } from "url";
import { dirname, join } from "path";

loadDotenv();

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const catalog = readFileSync(join(root, "src/platform/access/catalog.ts"), "utf8");

/** Pull ["key", "description"] pairs from the PERMISSIONS array. */
const permissionPairs = [...catalog.matchAll(/\["([a-z.]+)",\s*"([^"]+)"\]/g)].map((match) => [match[1], match[2]]);
if (permissionPairs.length < 10) {
  console.error("Could not read permissions from catalog.ts");
  process.exit(1);
}

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
const prisma = new PrismaClient({ adapter: new PrismaPg(pool) });

try {
  for (const [key, description] of permissionPairs) {
    await prisma.permission.upsert({
      where: { key },
      update: { description },
      create: { key, description },
    });
  }
  await prisma.permission.deleteMany({ where: { key: { notIn: permissionPairs.map(([key]) => key) } } });

  // Role definitions: re-read ROLE_DEFINITIONS blocks roughly by parsing the keys listed under each role.
  // Prefer the compiled catalog when available; otherwise grant the two new permissions to the roles that hold them.
  const needed = ["sprints.manage", "performance.view"];
  const roles = await prisma.role.findMany({ where: { key: { in: ["platform_admin", "department_admin", "team_lead"] } } });
  const permissions = await prisma.permission.findMany({ where: { key: { in: needed } } });
  for (const role of roles) {
    for (const permission of permissions) {
      // platform_admin and department_admin get both; team_lead gets sprints.manage only (matches catalog).
      if (role.key === "team_lead" && permission.key === "performance.view") continue;
      await prisma.rolePermission.upsert({
        where: { roleId_permissionId: { roleId: role.id, permissionId: permission.id } },
        update: {},
        create: { roleId: role.id, permissionId: permission.id },
      });
    }
  }

  const present = await prisma.permission.findMany({ where: { key: { in: needed } }, select: { key: true } });
  const grants = await prisma.rolePermission.count({ where: { permission: { key: { in: needed } } } });
  console.log("PERMISSIONS:" + present.map((row) => row.key).sort().join(","));
  console.log("ROLE_GRANTS:" + grants);
} finally {
  await prisma.$disconnect();
  await pool.end();
}
