import { Injectable, OnModuleInit } from "@nestjs/common";
import { PrismaService } from "../database/prisma.service";

const MEETING_TYPES = [
  ["project", "Project meeting"],
  ["standup", "Engineering stand-up"],
  ["planning", "Planning meeting"],
  ["technical_review", "Technical review"],
  ["retrospective", "Retrospective"],
  ["management", "Management meeting"],
  ["general", "General discussion"],
];

@Injectable()
export class MeetingsSeed implements OnModuleInit {
  constructor(private readonly prisma: PrismaService) {}

  async onModuleInit() {
    for (const [key, name] of MEETING_TYPES) {
      await this.prisma.meetingType.upsert({ where: { key }, update: { name }, create: { key, name } });
    }
  }
}
