import { createReadStream } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { Injectable, NotFoundException, StreamableFile, UnprocessableEntityException } from "@nestjs/common";
import { PrismaService } from "../database/prisma.service";
import { describeActivity } from "../engineering/activity";
import { visibleDepartmentIds } from "../platform/access/catalog";
import { AccessService } from "../platform/access/access.service";
import { AuditService } from "../platform/audit/audit.service";

const ALLOWED_TYPES = new Set([
  "text/plain",
  "text/csv",
  "application/pdf",
  "application/json",
  "application/zip",
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
]);

export interface UploadedPayload {
  originalname: string;
  mimetype: string;
  size: number;
  buffer: Buffer;
}

const SHARED_SERVICES = [
  "Identity and sessions",
  "Organization structure",
  "Central permissions",
  "Meetings and contributions",
  "Notifications",
  "Files",
  "Search",
  "Audit",
];

@Injectable()
export class WorkspaceService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: AccessService,
    private readonly audit: AuditService,
  ) {}

  async modules(actorId: string) {
    await this.access.departmentScope(actorId, "departments.view");
    const departments = await this.prisma.department.findMany({ orderBy: { name: "asc" }, select: { id: true, code: true, name: true } });
    return {
      message: "Platform modules retrieved.",
      data: {
        sharedServices: SHARED_SERVICES,
        note: "A new department reuses these services. Its workflows stay in its own module and are not added until that department has an approved specification.",
        departments: departments.map((department) => ({
          ...department,
          module: department.code === "ENG" ? "engineering" : null,
        })),
      },
    };
  }

  async search(actorId: string, query: string) {
    const term = query.trim();
    if (term.length < 2) throw new UnprocessableEntityException("Enter at least two characters.");
    const grants = await this.access.grantsFor(actorId);
    const contains = { contains: term, mode: "insensitive" as const };
    const results: { type: string; id: string; title: string; subtitle: string }[] = [];
    const projectScope = visibleDepartmentIds(grants, "projects.view");
    if (projectScope === "all" || projectScope.length > 0) {
      const projects = await this.prisma.project.findMany({
        where: { ...(projectScope === "all" ? {} : { departmentId: { in: projectScope } }), OR: [{ name: contains }, { key: contains }] },
        take: 20,
      });
      results.push(...projects.map((project) => ({ type: "project", id: project.id, title: project.name, subtitle: project.key })));
    }
    const taskScope = visibleDepartmentIds(grants, "tasks.view");
    if (taskScope === "all" || taskScope.length > 0) {
      const items = await this.prisma.workItem.findMany({
        where: {
          ...(taskScope === "all" ? {} : { project: { departmentId: { in: taskScope } } }),
          title: contains,
        },
        include: { project: { select: { key: true } } },
        take: 20,
      });
      results.push(...items.map((item) => ({ type: "work", id: item.id, title: item.title, subtitle: `${item.project.key}-${item.number}` })));
    }
    const meetingScope = visibleDepartmentIds(grants, "meetings.view");
    if (meetingScope === "all" || meetingScope.length > 0) {
      const meetings = await this.prisma.meeting.findMany({
        where: { ...(meetingScope === "all" ? {} : { departmentId: { in: meetingScope } }), title: contains },
        take: 20,
      });
      const contributions = await this.prisma.contribution.findMany({
        where: { ...(meetingScope === "all" ? {} : { departmentId: { in: meetingScope } }), title: contains },
        take: 20,
      });
      results.push(
        ...meetings.map((meeting) => ({ type: "meeting", id: meeting.id, title: meeting.title, subtitle: "Meeting" })),
        ...contributions.map((contribution) => ({ type: "contribution", id: contribution.id, title: contribution.title, subtitle: "Contribution" })),
      );
    }
    return { message: "Search completed.", data: results };
  }

  async activity(actorId: string) {
    const scope = await this.access.departmentScope(actorId, "tasks.view");
    const entries = await this.prisma.workItemHistory.findMany({
      where: scope === "all" ? {} : { workItem: { project: { departmentId: { in: scope } } } },
      orderBy: { createdAt: "desc" },
      take: 30,
      include: {
        actor: { select: { firstName: true, lastName: true } },
        toUser: { select: { firstName: true, lastName: true } },
        workItem: { select: { number: true, project: { select: { key: true } } } },
      },
    });
    return {
      message: "Activity retrieved.",
      data: entries.map((entry) => ({
        id: entry.id,
        message: describeActivity(entry),
        createdAt: entry.createdAt,
        actor: `${entry.actor.firstName} ${entry.actor.lastName}`,
        workItemId: entry.workItemId,
      })),
    };
  }

  async upload(actorId: string, file: UploadedPayload | undefined, input: { departmentId: string; resourceType?: string; resourceId?: string }) {
    if (!file) throw new UnprocessableEntityException("Choose a file to upload.");
    await this.access.assert(actorId, "files.manage", { departmentId: input.departmentId });
    if (!ALLOWED_TYPES.has(file.mimetype)) {
      throw new UnprocessableEntityException("This file type is not accepted.");
    }
    const storageKey = randomUUID();
    const directory = path.join(process.cwd(), "storage");
    await mkdir(directory, { recursive: true });
    await writeFile(path.join(directory, storageKey), file.buffer);
    const record = await this.prisma.storedFile.create({
      data: {
        departmentId: input.departmentId,
        uploadedById: actorId,
        fileName: path.basename(file.originalname).slice(0, 180) || "file",
        storageKey,
        mimeType: file.mimetype,
        sizeBytes: file.size,
        resourceType: input.resourceType || null,
        resourceId: input.resourceId || null,
      },
    });
    await this.audit.record({
      actorId,
      action: "files.upload",
      resourceType: "file",
      resourceId: record.id,
      departmentId: input.departmentId,
    });
    return { message: "File stored.", data: { id: record.id, fileName: record.fileName, mimeType: record.mimeType, sizeBytes: record.sizeBytes } };
  }

  async listFiles(actorId: string, resourceType?: string, resourceId?: string) {
    const scope = await this.access.departmentScope(actorId, "files.manage");
    const files = await this.prisma.storedFile.findMany({
      where: {
        ...(scope === "all" ? {} : { departmentId: { in: scope } }),
        ...(resourceType ? { resourceType } : {}),
        ...(resourceId ? { resourceId } : {}),
      },
      orderBy: { createdAt: "desc" },
      select: { id: true, fileName: true, mimeType: true, sizeBytes: true, resourceType: true, resourceId: true, createdAt: true },
    });
    return { message: "Files retrieved.", data: files };
  }

  async download(actorId: string, id: string) {
    const record = await this.prisma.storedFile.findUnique({ where: { id } });
    if (!record) throw new NotFoundException("File not found.");
    await this.access.assert(actorId, "files.manage", { departmentId: record.departmentId });
    await this.audit.record({
      actorId,
      action: "files.download",
      resourceType: "file",
      resourceId: id,
      departmentId: record.departmentId,
    });
    const stream = createReadStream(path.join(process.cwd(), "storage", record.storageKey));
    return new StreamableFile(stream, {
      type: record.mimeType,
      disposition: `attachment; filename="${record.fileName.split('"').join("")}"`,
    });
  }
}
