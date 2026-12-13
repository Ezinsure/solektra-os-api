import { WorkKind, WorkPriority, WorkStatus } from "@prisma/client";
import { Transform, Type } from "class-transformer";
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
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
  ValidateNested,
} from "class-validator";

const trim = ({ value }: { value: unknown }) => (typeof value === "string" ? value.trim() : value);
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const DATE_MESSAGE = "must be a date in the form YYYY-MM-DD";

export const MAX_BULK = 100;
export const MAX_VIEWS_PER_PROJECT = 20;

export class CreateSprintDto {
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MinLength(1)
  @MaxLength(80)
  name?: string;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(500)
  goal?: string;

  @IsOptional()
  @Matches(DATE_PATTERN, { message: `startsOn ${DATE_MESSAGE}` })
  @IsISO8601({ strict: true })
  startsOn?: string;

  @IsOptional()
  @Matches(DATE_PATTERN, { message: `endsOn ${DATE_MESSAGE}` })
  @IsISO8601({ strict: true })
  endsOn?: string;
}

export class UpdateSprintDto {
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(2_147_483_647)
  version!: number;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MinLength(1)
  @MaxLength(80)
  name?: string;

  /** null clears the goal. */
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(500)
  goal?: string | null;

  /** null clears the date. */
  @IsOptional()
  @Matches(DATE_PATTERN, { message: `startsOn ${DATE_MESSAGE}` })
  @IsISO8601({ strict: true })
  startsOn?: string | null;

  @IsOptional()
  @Matches(DATE_PATTERN, { message: `endsOn ${DATE_MESSAGE}` })
  @IsISO8601({ strict: true })
  endsOn?: string | null;
}

export class StartSprintDto {
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(2_147_483_647)
  version!: number;

  @IsOptional()
  @Matches(DATE_PATTERN, { message: `startsOn ${DATE_MESSAGE}` })
  @IsISO8601({ strict: true })
  startsOn?: string;

  @IsOptional()
  @Matches(DATE_PATTERN, { message: `endsOn ${DATE_MESSAGE}` })
  @IsISO8601({ strict: true })
  endsOn?: string;
}

export class CompleteSprintDto {
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(2_147_483_647)
  version!: number;

  /** The planned sprint that receives unfinished work. Leave out or send null to return it to the backlog. */
  @IsOptional()
  @IsUUID()
  carryTo?: string | null;
}

export class RankDto {
  /** Place the ticket just above this one. */
  @IsOptional()
  @IsUUID()
  beforeId?: string;

  /** Place the ticket just below this one. */
  @IsOptional()
  @IsUUID()
  afterId?: string;
}

export class BulkChangeDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_BULK)
  @ArrayUnique()
  @IsUUID(undefined, { each: true })
  ids!: string[];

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

  /** null returns the tickets to the backlog. */
  @IsOptional()
  @IsUUID()
  sprintId?: string | null;

  /** Needed when the status is Blocked. */
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(500)
  reason?: string;
}

export class ViewFiltersDto {
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(100)
  search?: string;

  @IsOptional()
  @IsEnum(WorkKind)
  kind?: WorkKind;

  @IsOptional()
  @IsEnum(WorkPriority)
  priority?: WorkPriority;

  @IsOptional()
  @IsEnum(WorkStatus)
  status?: WorkStatus;

  @IsOptional()
  @IsUUID()
  assigneeId?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(4)
  @ArrayUnique()
  @IsIn(["mine", "blocked", "overdue", "unassigned"], { each: true })
  quick?: Array<"mine" | "blocked" | "overdue" | "unassigned">;

  @IsOptional()
  @IsIn(["comfortable", "compact"])
  density?: "comfortable" | "compact";
}

export class CreateSavedViewDto {
  @Transform(trim)
  @IsString()
  @MinLength(1)
  @MaxLength(60)
  name!: string;

  @ValidateNested()
  @Type(() => ViewFiltersDto)
  filters!: ViewFiltersDto;
}

export class UpdateSavedViewDto {
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MinLength(1)
  @MaxLength(60)
  name?: string;

  @IsOptional()
  @ValidateNested()
  @Type(() => ViewFiltersDto)
  filters?: ViewFiltersDto;
}
