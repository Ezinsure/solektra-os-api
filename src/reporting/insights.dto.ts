import { IsOptional, IsUUID, Matches } from "class-validator";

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
