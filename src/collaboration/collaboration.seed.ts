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

const CONTRIBUTION_TYPES = [
  ["suggestion", "Suggestion", false],
  ["requirement", "Requirement", true],
  ["bug", "Bug or issue", true],
  ["improvement", "Improvement", true],
  ["decision", "Decision", false],
  ["action_point", "Action point", true],
  ["technical_concern", "Technical concern", false],
  ["discussion", "General discussion", false],
] as const;

@Injectable()
export class CollaborationSeed implements OnModuleInit {
  constructor(private readonly prisma: PrismaService) {}

  async onModuleInit() {
    for (const [key, name] of MEETING_TYPES) {
      await this.prisma.meetingType.upsert({ where: { key }, update: { name }, create: { key, name } });
    }
    for (const [key, name, actionable] of CONTRIBUTION_TYPES) {
      await this.prisma.contributionType.upsert({
        where: { key },
        update: { name, actionable },
        create: { key, name, actionable },
      });
    }
  }
}
