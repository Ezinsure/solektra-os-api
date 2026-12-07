import { Injectable, OnModuleDestroy, OnModuleInit } from "@nestjs/common";
import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import { Pool } from "pg";
import { AppConfig } from "../config/app-config.service";

@Injectable()
export class PrismaService extends PrismaClient implements OnModuleInit, OnModuleDestroy {
  private readonly pool: Pool;
  private keepalive?: ReturnType<typeof setInterval>;

  constructor(config: AppConfig) {
    const pool = new Pool({
      connectionString: config.env.DATABASE_URL,
      max: 10,
      idleTimeoutMillis: 0,
      connectionTimeoutMillis: 10_000,
      keepAlive: true,
      keepAliveInitialDelayMillis: 10_000,
    });
    super({ adapter: new PrismaPg(pool) });
    this.pool = pool;
  }

  async onModuleInit(): Promise<void> {
    await this.$connect();
    await this.$queryRaw`SELECT 1`;
    this.keepalive = setInterval(() => {
      void this.$queryRaw`SELECT 1`.catch(() => undefined);
    }, 20_000);
    this.keepalive.unref?.();
  }

  async onModuleDestroy(): Promise<void> {
    if (this.keepalive) clearInterval(this.keepalive);
    await this.$disconnect();
    await this.pool.end();
  }
}
