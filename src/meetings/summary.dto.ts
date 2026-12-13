import { PointKind, WorkPriority } from "@prisma/client";
import { Transform } from "class-transformer";
import { IsEnum, IsInt, IsISO8601, IsObject, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min, MinLength } from "class-validator";

const trim = ({ value }: { value: unknown }) => (typeof value === "string" ? value.trim() : value);

export class CreateSectionDto {
  @Transform(trim)
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  title!: string;
}

export class UpdateSectionDto {
  @IsInt()
  @Min(1)
  @Max(2_147_483_647)
  version!: number;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  title?: string;

  /** Zero-based place among the meeting's sections. */
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(100_000)
  position?: number;
}

export class CreatePointDto {
  @IsOptional()
  @IsEnum(PointKind)
  kind?: PointKind;

  @IsObject()
  content!: Record<string, unknown>;
}

export class UpdatePointDto {
  @IsInt()
  @Min(1)
  @Max(2_147_483_647)
  version!: number;

  @IsOptional()
  @IsEnum(PointKind)
  kind?: PointKind;

  @IsOptional()
  @IsObject()
  content?: Record<string, unknown>;

  /** Move the point into another section of the same meeting. */
  @IsOptional()
  @IsUUID()
  sectionId?: string;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(100_000)
  position?: number;
}

export class CreateTicketFromPointDto {
  @IsUUID()
  projectId!: string;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  title?: string;

  @IsOptional()
  @IsUUID()
  assigneeId?: string;

  @IsOptional()
  @IsEnum(WorkPriority)
  priority?: WorkPriority;

  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: "dueDate must be a date such as 2026-12-31." })
  @IsISO8601({ strict: true })
  dueDate?: string;
}
