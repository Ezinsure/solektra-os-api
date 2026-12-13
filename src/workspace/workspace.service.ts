import { randomUUID } from "node:crypto";
import { Inject, Injectable, NotFoundException, StreamableFile, UnprocessableEntityException } from "@nestjs/common";
import type { Readable } from "node:stream";
import { PrismaService } from "../database/prisma.service";
import { describeActivity } from "../engineering/activity";
import { grantAllows, visibleDepartmentIds } from "../platform/access/catalog";
import { AccessService } from "../platform/access/access.service";
import { AuditService } from "../platform/audit/audit.service";
import { ALLOWED_FILE_TYPES, matchesDeclaredType } from "./file-type";
import { FILE_STORE, FileStore } from "./file-store";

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
  "Meetings",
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
    @Inject(FILE_STORE) private readonly files: FileStore,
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
    if (term.length < 1) throw new UnprocessableEntityException("Enter something to search for.");
    const grants = await this.access.grantsFor(actorId);
    const results: SearchHit[] = [];
    const reference = parseReference(term);

    const taskScope = visibleDepartmentIds(grants, "tasks.view");
    if (reference && (taskScope === "all" || taskScope.length > 0)) {
      const match = await this.prisma.workItem.findFirst({
        where: {
          number: reference.number,
          project: {
            key: { equals: reference.key, mode: "insensitive" },
            ...(taskScope === "all" ? {} : { departmentId: { in: taskScope } }),
          },
        },
        include: { project: { select: { id: true, key: true } } },
      });
      if (match) {
        results.push(workHit(match, match.project));
      }
    }

    // A short query that looks like a reference only needs the exact match above.
    if (!reference || term.length >= 2) {
      const contains = { contains: term, mode: "insensitive" as const };
      const projectScope = visibleDepartmentIds(grants, "projects.view");
      if (term.length >= 2 && (projectScope === "all" || projectScope.length > 0)) {
        const projects = await this.prisma.project.findMany({
          where: { ...(projectScope === "all" ? {} : { departmentId: { in: projectScope } }), OR: [{ name: contains }, { key: contains }] },
          orderBy: { updatedAt: "desc" },
          take: 12,
        });
        results.push(
          ...projects.map((project) => ({
            type: "project" as const,
            id: project.id,
            title: project.name,
            subtitle: project.key,
            link: `/engineering/${project.id}`,
            updatedAt: project.updatedAt.toISOString(),
          })),
        );
      }
      if (term.length >= 2 && (taskScope === "all" || taskScope.length > 0)) {
        const items = await this.prisma.workItem.findMany({
          where: {
            ...(taskScope === "all" ? {} : { project: { departmentId: { in: taskScope } } }),
            title: contains,
          },
          include: { project: { select: { id: true, key: true } } },
          orderBy: { updatedAt: "desc" },
          take: 12,
        });
        const seen = new Set(results.filter((hit) => hit.type === "work").map((hit) => hit.id));
        for (const item of items) {
          if (seen.has(item.id)) continue;
          results.push(workHit(item, item.project));
        }
      }
      const meetingScope = visibleDepartmentIds(grants, "meetings.view");
      if (term.length >= 2 && (meetingScope === "all" || meetingScope.length > 0)) {
        const meetings = await this.prisma.meeting.findMany({
          where: { ...(meetingScope === "all" ? {} : { departmentId: { in: meetingScope } }), title: contains },
          orderBy: { updatedAt: "desc" },
          take: 12,
        });
        results.push(
          ...meetings.map((meeting) => ({
            type: "meeting" as const,
            id: meeting.id,
            title: meeting.title,
            subtitle: "Meeting",
            link: `/meetings/${meeting.id}`,
            updatedAt: meeting.updatedAt.toISOString(),
          })),
        );
      }
      const peopleScope = visibleDepartmentIds(grants, "users.view");
      if (term.length >= 2 && (peopleScope === "all" || peopleScope.length > 0)) {
        const people = await this.prisma.user.findMany({
          where: {
            status: "ACTIVE",
            ...(peopleScope === "all" ? {} : { departmentMemberships: { some: { departmentId: { in: peopleScope } } } }),
            OR: [{ firstName: contains }, { lastName: contains }, { email: contains }],
          },
          orderBy: [{ lastName: "asc" }, { firstName: "asc" }],
          take: 8,
          select: { id: true, firstName: true, lastName: true, email: true, updatedAt: true },
        });
        results.push(
          ...people.map((person) => ({
            type: "person" as const,
            id: person.id,
            title: `${person.firstName} ${person.lastName}`,
            subtitle: person.email,
            link: "/people",
            updatedAt: person.updatedAt.toISOString(),
          })),
        );
      }
    }

    results.sort((a, b) => {
      if (a.type === "work" && reference && a.subtitle.toLowerCase() === term.toLowerCase()) return -1;
      if (b.type === "work" && reference && b.subtitle.toLowerCase() === term.toLowerCase()) return 1;
      return new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime();
    });
    return { message: "Search completed.", data: results.slice(0, 30) };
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
    if (!ALLOWED_FILE_TYPES.has(file.mimetype) || !matchesDeclaredType(file.buffer, file.mimetype)) {
      throw new UnprocessableEntityException("This file type is not accepted, or the content does not match its type.");
    }
    const department = await this.prisma.department.findUnique({ where: { id: input.departmentId }, select: { id: true } });
    if (!department) throw new UnprocessableEntityException({ message: "Validation failed.", errors: { departmentId: ["Department not found."] } });
    await this.assertAttachable(input);
    const storageKey = randomUUID();
    await this.files.put(storageKey, file.buffer);
    const record = await this.prisma.storedFile.create({
      data: {
        departmentId: input.departmentId,
        uploadedById: actorId,
        fileName: baseName(file.originalname).slice(0, 180) || "file",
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

  /** A file may only be attached to a record that exists in the same department. */
  private async assertAttachable(input: { departmentId: string; resourceType?: string; resourceId?: string }) {
    if (!input.resourceType && !input.resourceId) return;
    if (!input.resourceType || !input.resourceId) {
      throw new UnprocessableEntityException({ message: "Validation failed.", errors: { resourceId: ["Give both the record type and the record."] } });
    }
    const found =
      input.resourceType === "project"
        ? await this.prisma.project.count({ where: { id: input.resourceId, departmentId: input.departmentId } })
        : input.resourceType === "meeting"
          ? await this.prisma.meeting.count({ where: { id: input.resourceId, departmentId: input.departmentId } })
          : await this.prisma.workItem.count({ where: { id: input.resourceId, project: { departmentId: input.departmentId } } });
    if (found === 0) {
      throw new UnprocessableEntityException({ message: "Validation failed.", errors: { resourceId: ["That record does not exist in this department."] } });
    }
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
    const grants = await this.access.grantsFor(actorId);
    // A file in another department looks the same as a missing one.
    if (!record || !grantAllows(grants, "files.manage", { departmentId: record.departmentId })) {
      throw new NotFoundException("File not found.");
    }
    await this.audit.record({
      actorId,
      action: "files.download",
      resourceType: "file",
      resourceId: id,
      departmentId: record.departmentId,
    });
    const stream = (await this.files.open(record.storageKey)) as Readable;
    return new StreamableFile(stream, {
      type: record.mimeType,
      disposition: `attachment; filename="${record.fileName.split('"').join("")}"`,
    });
  }
}

function baseName(name: string): string {
  const parts = name.replace(/\\/g, "/").split("/");
  return parts[parts.length - 1] || "file";
}

export interface SearchHit {
  type: "project" | "work" | "meeting" | "person";
  id: string;
  title: string;
  subtitle: string;
  link: string;
  updatedAt: string;
}

/** Ticket references look like ENG-12 or eng-12. */
function parseReference(term: string): { key: string; number: number } | null {
  const match = /^([A-Za-z][A-Za-z0-9]{0,15})-(\d{1,9})$/.exec(term);
  if (!match) return null;
  return { key: match[1].toUpperCase(), number: Number(match[2]) };
}

function workHit(item: { id: string; title: string; number: number; updatedAt: Date }, project: { id: string; key: string }): SearchHit {
  return {
    type: "work",
    id: item.id,
    title: item.title,
    subtitle: `${project.key}-${item.number}`,
    link: `/engineering/${project.id}/work/${item.id}`,
    updatedAt: item.updatedAt.toISOString(),
  };
}
