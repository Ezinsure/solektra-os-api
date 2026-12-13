import { BugResolution, ProjectPriority, ProjectStatus, WorkKind, WorkPriority, WorkStatus } from "@prisma/client";
import { Transform, Type } from "class-transformer";
import {
  IsEnum,
  IsIn,
  IsInt,
  IsISO8601,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
} from "class-validator";
import { PageQueryDto } from "../common/pagination";

const trim = ({ value }: { value: unknown }) => (typeof value === "string" ? value.trim() : value);
/** Treats an empty string from a form as "no value". */
const blankToUndefined = ({ value }: { value: unknown }) => {
  const text = typeof value === "string" ? value.trim() : value;
  return text === "" ? undefined : text;
};

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const DATE_MESSAGE = "must be a date in the form YYYY-MM-DD";

export const MAX_TITLE = 200;
export const MAX_TEXT = 10_000;
export const MAX_COMMENT = 5_000;

export class ProjectListQueryDto extends PageQueryDto {
  @IsOptional()
  @Transform(blankToUndefined)
  @IsString()
  @MaxLength(100)
  search?: string;

  @IsOptional()
  @IsEnum(ProjectStatus)
  status?: ProjectStatus;

  @IsOptional()
  @IsUUID()
  departmentId?: string;

  @IsOptional()
  @IsIn(["name", "key", "status", "priority", "createdAt", "updatedAt"])
  sort?: "name" | "key" | "status" | "priority" | "createdAt" | "updatedAt";
}

export class CreateProjectDto {
  @IsUUID()
  departmentId!: string;

  @Transform(trim)
  @Matches(/^[A-Za-z][A-Za-z0-9]{1,9}$/, { message: "key must be 2 to 10 letters or digits and start with a letter" })
  key!: string;

  @Transform(trim)
  @IsString()
  @MinLength(2)
  @MaxLength(120)
  name!: string;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(MAX_TEXT)
  description?: string;

  @IsOptional()
  @IsEnum(ProjectPriority)
  priority?: ProjectPriority;

  @IsUUID()
  ownerId!: string;

  @IsOptional()
  @Transform(blankToUndefined)
  @Matches(DATE_PATTERN, { message: `startDate ${DATE_MESSAGE}` })
  @IsISO8601({ strict: true })
  startDate?: string;

  @IsOptional()
  @Transform(blankToUndefined)
  @Matches(DATE_PATTERN, { message: `targetDate ${DATE_MESSAGE}` })
  @IsISO8601({ strict: true })
  targetDate?: string;
}

export class UpdateProjectDto {
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MinLength(2)
  @MaxLength(120)
  name?: string;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(MAX_TEXT)
  description?: string;

  @IsOptional()
  @IsEnum(ProjectStatus)
  status?: ProjectStatus;

  @IsOptional()
  @IsEnum(ProjectPriority)
  priority?: ProjectPriority;

  @IsOptional()
  @IsUUID()
  ownerId?: string;

  /** null clears the date. */
  @IsOptional()
  @Matches(DATE_PATTERN, { message: `startDate ${DATE_MESSAGE}` })
  @IsISO8601({ strict: true })
  startDate?: string | null;

  @IsOptional()
  @Matches(DATE_PATTERN, { message: `targetDate ${DATE_MESSAGE}` })
  @IsISO8601({ strict: true })
  targetDate?: string | null;
}

export class AddMemberDto {
  @IsUUID()
  userId!: string;
}

export class WorkListQueryDto extends PageQueryDto {
  @IsOptional()
  @IsUUID()
  projectId?: string;

  @IsOptional()
  @IsEnum(WorkKind)
  kind?: WorkKind;

  @IsOptional()
  @IsEnum(WorkStatus)
  status?: WorkStatus;

  @IsOptional()
  @IsEnum(WorkPriority)
  priority?: WorkPriority;

  @IsOptional()
  @IsUUID()
  assigneeId?: string;

  @IsOptional()
  @Transform(blankToUndefined)
  @IsString()
  @MaxLength(100)
  search?: string;

  @IsOptional()
  @IsIn(["true", "false"])
  backlog?: string;

  @IsOptional()
  @IsIn(["true", "false"])
  mine?: string;

  @IsOptional()
  @IsIn(["true", "false"])
  unassigned?: string;

  /** A sprint id, or "none" for work that is in no sprint. */
  @IsOptional()
  @Matches(/^(none|[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})$/, { message: "sprintId must be an id or none" })
  sprintId?: string;

  @IsOptional()
  @IsIn(["true", "false"])
  overdue?: string;

  @IsOptional()
  @IsIn(["true", "false"])
  blocked?: string;

  @IsOptional()
  @IsIn(["rank", "number", "title", "status", "priority", "dueDate", "createdAt", "updatedAt"])
  sort?: "rank" | "number" | "title" | "status" | "priority" | "dueDate" | "createdAt" | "updatedAt";
}

export class CreateWorkDto {
  @IsUUID()
  projectId!: string;

  @IsEnum(WorkKind)
  kind!: WorkKind;

  @Transform(trim)
  @IsString()
  @MinLength(1)
  @MaxLength(MAX_TITLE)
  title!: string;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(MAX_TEXT)
  description?: string;

  @IsOptional()
  @IsIn(["FEATURE", "IMPROVEMENT", "BUG_FIX", "TECHNICAL_DEBT", "RESEARCH", "MAINTENANCE", "GENERAL"])
  workType?: "FEATURE" | "IMPROVEMENT" | "BUG_FIX" | "TECHNICAL_DEBT" | "RESEARCH" | "MAINTENANCE" | "GENERAL";

  @IsOptional()
  @IsEnum(WorkPriority)
  priority?: WorkPriority;

  @IsOptional()
  @IsIn(["CRITICAL", "MAJOR", "MINOR", "TRIVIAL"])
  severity?: "CRITICAL" | "MAJOR" | "MINOR" | "TRIVIAL";

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(13)
  complexity?: number;

  @IsOptional()
  @Transform(blankToUndefined)
  @IsUUID()
  assigneeId?: string;

  @IsOptional()
  @Transform(blankToUndefined)
  @Matches(DATE_PATTERN, { message: `dueDate ${DATE_MESSAGE}` })
  @IsISO8601({ strict: true })
  dueDate?: string;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(MAX_TEXT)
  stepsToReproduce?: string;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(MAX_TEXT)
  expectedBehavior?: string;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(MAX_TEXT)
  actualBehavior?: string;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(500)
  environment?: string;
}

export class UpdateWorkDto {
  /** The version the client last saw. A stale version is rejected with 409. */
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(2_147_483_647)
  version!: number;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MinLength(1)
  @MaxLength(MAX_TITLE)
  title?: string;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(MAX_TEXT)
  description?: string | null;

  @IsOptional()
  @IsEnum(WorkStatus)
  status?: WorkStatus;

  @IsOptional()
  @IsEnum(WorkPriority)
  priority?: WorkPriority;

  /** null removes the assignee. */
  @IsOptional()
  @IsUUID()
  assigneeId?: string | null;

  /** null removes the due date. */
  @IsOptional()
  @Matches(DATE_PATTERN, { message: `dueDate ${DATE_MESSAGE}` })
  @IsISO8601({ strict: true })
  dueDate?: string | null;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(13)
  complexity?: number;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(1_000_000)
  rank?: number;

  @IsOptional()
  @IsEnum(BugResolution)
  resolution?: BugResolution;

  /** The sprint to put the ticket in. null returns it to the backlog. */
  @IsOptional()
  @IsUUID()
  sprintId?: string | null;

  /** Required when moving to Blocked; kept on the history entry for any status change. */
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(500)
  reason?: string;
}

export class CommentDto {
  @Transform(trim)
  @IsString()
  @MinLength(1)
  @MaxLength(MAX_COMMENT)
  body!: string;
}

export class DependencyDto {
  @IsUUID()
  dependsOnId!: string;
}
