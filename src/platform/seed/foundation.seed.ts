import { Injectable, Logger, OnModuleInit } from "@nestjs/common";
import { AccountStatus } from "@prisma/client";
import { AppConfig } from "../../config/app-config.service";
import { PrismaService } from "../../database/prisma.service";
import { PERMISSIONS, ROLE_DEFINITIONS } from "../access/catalog";
import { hashPassword, passwordErrors } from "../security/password";

@Injectable()
export class FoundationSeed implements OnModuleInit {
  private readonly logger = new Logger(FoundationSeed.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: AppConfig,
  ) {}

  async onModuleInit(): Promise<void> {
    await this.seed();
  }

  async seed(): Promise<void> {
    const organization = await this.prisma.organization.upsert({
      where: { id: await this.organizationId() },
      update: { name: this.config.env.ORGANIZATION_NAME, timezone: this.config.env.DEFAULT_TIMEZONE },
      create: {
        name: this.config.env.ORGANIZATION_NAME,
        timezone: this.config.env.DEFAULT_TIMEZONE,
      },
    });

    for (const [key, description] of PERMISSIONS) {
      await this.prisma.permission.upsert({
        where: { key },
        update: { description },
        create: { key, description },
      });
    }

    // Permissions that are no longer in the catalog stop existing, and their role grants go with them.
    await this.prisma.permission.deleteMany({ where: { key: { notIn: PERMISSIONS.map(([key]) => key) } } });

    for (const [key, definition] of Object.entries(ROLE_DEFINITIONS)) {
      const role = await this.prisma.role.upsert({
        where: { key },
        update: { name: definition.name, description: definition.description },
        create: { key, name: definition.name, description: definition.description, system: true },
      });
      const permissions = await this.prisma.permission.findMany({
        where: { key: { in: [...definition.permissions] } },
      });
      await this.prisma.rolePermission.deleteMany({ where: { roleId: role.id } });
      await this.prisma.rolePermission.createMany({
        data: permissions.map((permission) => ({ roleId: role.id, permissionId: permission.id })),
      });
    }

    // Roles that are no longer defined go away once nobody holds them.
    await this.prisma.role.deleteMany({ where: { key: { notIn: Object.keys(ROLE_DEFINITIONS) }, assignments: { none: {} } } });

    await this.prisma.department.upsert({
      where: { organizationId_code: { organizationId: organization.id, code: "ENG" } },
      update: { name: "Engineering" },
      create: {
        organizationId: organization.id,
        name: "Engineering",
        code: "ENG",
        description: "Software engineering department",
      },
    });

    await this.seedAdmin();
  }

  private async organizationId(): Promise<string> {
    const existing = await this.prisma.organization.findFirst({ orderBy: { createdAt: "asc" } });
    return existing?.id ?? "00000000-0000-4000-8000-000000000001";
  }

  private async seedAdmin(): Promise<void> {
    const email = process.env.ADMIN_EMAIL?.toLowerCase();
    const password = process.env.ADMIN_PASSWORD;
    if (!email || !password) {
      return;
    }
    const errors = passwordErrors(password);
    if (errors.length > 0) {
      this.logger.warn(`ADMIN_PASSWORD was ignored: ${errors.join(" ")}`);
      return;
    }
    const existing = await this.prisma.user.findUnique({ where: { email } });
    if (existing) {
      return;
    }
    const engineering = await this.prisma.department.findFirst({ where: { code: "ENG" } });
    const role = await this.prisma.role.findUniqueOrThrow({ where: { key: "platform_admin" } });
    const admin = await this.prisma.user.create({
      data: {
        email,
        passwordHash: await hashPassword(password),
        firstName: process.env.ADMIN_FIRST_NAME ?? "Platform",
        lastName: process.env.ADMIN_LAST_NAME ?? "Admin",
        status: AccountStatus.ACTIVE,
        timezone: this.config.env.DEFAULT_TIMEZONE,
        ...(engineering
          ? { departmentMemberships: { create: { departmentId: engineering.id } } }
          : {}),
        roleAssignments: { create: { roleId: role.id } },
      },
    });
    this.logger.log(`Created platform administrator ${admin.email}`);
  }
}
