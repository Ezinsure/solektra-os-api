import { IsIn, IsOptional, IsString, IsUUID, MaxLength } from "class-validator";

/** What a stored file can be attached to. */
export const FILE_RESOURCES = ["project", "work_item", "meeting"] as const;

export class SearchQueryDto {
  @IsOptional()
  @IsString()
  @MaxLength(100)
  q?: string;
}

export class FileListQueryDto {
  @IsOptional()
  @IsIn(FILE_RESOURCES)
  resourceType?: (typeof FILE_RESOURCES)[number];

  @IsOptional()
  @IsUUID()
  resourceId?: string;
}

export class UploadBodyDto {
  @IsUUID()
  departmentId!: string;

  @IsOptional()
  @IsIn(FILE_RESOURCES)
  resourceType?: (typeof FILE_RESOURCES)[number];

  @IsOptional()
  @IsUUID()
  resourceId?: string;
}
