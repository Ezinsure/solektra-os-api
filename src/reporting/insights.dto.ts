import { ProjectHealth } from "@prisma/client";
import { IsEnum, IsIn, IsOptional, IsString, IsUUID, Matches, MaxLength, ValidateIf } from "class-validator";

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** A reporting period in Africa/Kigali calendar days. Real dates and the length are checked when it is used. */
export class PeriodQueryDto {
  @IsOptional()
  @Matches(DAY, { message: "from must use the form YYYY-MM-DD." })
  from?: string;

  @IsOptional()
  @Matches(DAY, { message: "to must use the form YYYY-MM-DD." })
  to?: string;
}

export class PortfolioQueryDto extends PeriodQueryDto {
  @IsOptional()
  @IsUUID()
  departmentId?: string;
}

export class PeopleQueryDto extends PortfolioQueryDto {
  @IsOptional()
  @IsUUID()
  teamId?: string;
}

export class ExportQueryDto extends PortfolioQueryDto {
  @IsOptional()
  @IsIn(["engineering", "management"])
  kind?: "engineering" | "management";
}

export class HealthDto {
  /** A health value, or null to return to the automatic assessment. */
  @ValidateIf((_, value) => value !== null)
  @IsEnum(ProjectHealth)
  health!: ProjectHealth | null;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  note?: string;
}
