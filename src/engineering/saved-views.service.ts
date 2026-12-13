import { ConflictException, Injectable, NotFoundException, UnprocessableEntityException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { PrismaService } from "../database/prisma.service";
import { AccessService } from "../platform/access/access.service";
import { grantAllows } from "../platform/access/catalog";
import { CreateSavedViewDto, MAX_VIEWS_PER_PROJECT, UpdateSavedViewDto, ViewFiltersDto } from "./planning.dto";

const publicFields = { id: true, projectId: true, name: true, filters: true, createdAt: true, updatedAt: true } as const;

/** Drops fields the person did not set, so the stored filters stay small and predictable. */
function cleanFilters(filters: ViewFiltersDto): Prisma.InputJsonObject {
  const clean: Record<string, Prisma.InputJsonValue> = {};
  if (filters.search) clean.search = filters.search;
  if (filters.kind) clean.kind = filters.kind;
  if (filters.priority) clean.priority = filters.priority;
  if (filters.status) clean.status = filters.status;
  if (filters.assigneeId) clean.assigneeId = filters.assigneeId;
  if (filters.quick?.length) clean.quick = filters.quick;
  if (filters.density) clean.density = filters.density;
  return clean;
}

/** A person's own saved filters for a project. Nobody else can read, change, or delete them. */
@Injectable()
export class SavedViewsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: AccessService,
  ) {}

  async list(actorId: string, projectId: string) {
    await this.requireProject(actorId, projectId);
    const views = await this.prisma.savedView.findMany({
      where: { userId: actorId, projectId },
      orderBy: [{ name: "asc" }, { id: "asc" }],
      select: publicFields,
    });
    return { message: "Saved views retrieved.", data: views };
  }

  async create(actorId: string, projectId: string, input: CreateSavedViewDto) {
    await this.requireProject(actorId, projectId);
    const count = await this.prisma.savedView.count({ where: { userId: actorId, projectId } });
    if (count >= MAX_VIEWS_PER_PROJECT) {
      throw new UnprocessableEntityException(`You can keep up to ${MAX_VIEWS_PER_PROJECT} saved views for a project. Delete one first.`);
    }
    try {
      const view = await this.prisma.savedView.create({
        data: { userId: actorId, projectId, name: input.name, filters: cleanFilters(input.filters) },
        select: publicFields,
      });
      return { message: "View saved.", data: view };
    } catch (error) {
      throw this.duplicate(error);
    }
  }

  async update(actorId: string, id: string, input: UpdateSavedViewDto) {
    await this.requireOwn(actorId, id);
    try {
      const view = await this.prisma.savedView.update({
        where: { id },
        data: { ...(input.name !== undefined ? { name: input.name } : {}), ...(input.filters ? { filters: cleanFilters(input.filters) } : {}) },
        select: publicFields,
      });
      return { message: "View saved.", data: view };
    } catch (error) {
      throw this.duplicate(error);
    }
  }

  async remove(actorId: string, id: string) {
    await this.requireOwn(actorId, id);
    await this.prisma.savedView.delete({ where: { id } });
    return { message: "View deleted.", data: { id } };
  }

  private duplicate(error: unknown) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      return new ConflictException("You already have a view with that name.");
    }
    return error;
  }

  /** Another person's view looks the same as one that does not exist. */
  private async requireOwn(actorId: string, id: string) {
    const view = await this.prisma.savedView.findFirst({ where: { id, userId: actorId }, select: { id: true } });
    if (!view) throw new NotFoundException("View not found.");
  }

  private async requireProject(actorId: string, projectId: string) {
    const project = await this.prisma.project.findUnique({ where: { id: projectId }, select: { departmentId: true } });
    const grants = await this.access.grantsFor(actorId);
    if (!project || !grantAllows(grants, "tasks.view", { departmentId: project.departmentId })) {
      throw new NotFoundException("Project not found.");
    }
  }
}
