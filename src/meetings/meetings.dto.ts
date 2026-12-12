import { MeetingStatus } from "@prisma/client";
import { Transform } from "class-transformer";
import { ArrayMaxSize, IsArray, IsEnum, IsIn, IsISO8601, IsOptional, IsString, IsUUID, MaxLength, MinLength } from "class-validator";
import { PageQueryDto } from "../common/pagination";

const trim = ({ value }: { value: unknown }) => (typeof value === "string" ? value.trim() : value);

/** An empty string from a form means "no value". */
const blankToUndefined = ({ value }: { value: unknown }) => {
  const text = typeof value === "string" ? value.trim() : value;
  return text === "" ? undefined : text;
};

export const MAX_MEETING_TITLE = 200;
export const MAX_MEETING_TEXT = 10_000;

export class MeetingListQueryDto extends PageQueryDto {
  @IsOptional()
  @Transform(blankToUndefined)
  @IsString()
  @MaxLength(100)
  search?: string;

  @IsOptional()
  @IsEnum(MeetingStatus)
  status?: MeetingStatus;

  @IsOptional()
  @IsUUID()
  typeId?: string;

  @IsOptional()
  @IsUUID()
  departmentId?: string;

  /** Upcoming meetings have not ended yet, past meetings have. */
  @IsOptional()
  @IsIn(["upcoming", "past"])
  when?: "upcoming" | "past";

  @IsOptional()
  @IsIn(["title", "startsAt", "status", "createdAt"])
  sort?: "title" | "startsAt" | "status" | "createdAt";
}

export class PeopleQueryDto {
  @IsUUID()
  departmentId!: string;
}

export class CreateMeetingDto {
  @IsUUID()
  departmentId!: string;

  @IsUUID()
  typeId!: string;

  @Transform(trim)
  @IsString()
  @MinLength(2)
  @MaxLength(MAX_MEETING_TITLE)
  title!: string;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(MAX_MEETING_TEXT)
  description?: string;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(200)
  location?: string;

  @IsISO8601({ strict: true })
  startsAt!: string;

  @IsOptional()
  @Transform(blankToUndefined)
  @IsISO8601({ strict: true })
  endsAt?: string;

  @IsOptional()
  @Transform(blankToUndefined)
  @IsUUID()
  projectId?: string;

  @IsOptional()
  @Transform(blankToUndefined)
  @IsUUID()
  teamId?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(100)
  @IsUUID("all", { each: true })
  participantIds?: string[];
}

export class UpdateMeetingDto {
  @IsOptional()
  @IsUUID()
  typeId?: string;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MinLength(2)
  @MaxLength(MAX_MEETING_TITLE)
  title?: string;

  /** An empty string clears the text. */
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(MAX_MEETING_TEXT)
  description?: string;

  @IsOptional()
  @IsString()
  @MaxLength(MAX_MEETING_TEXT)
  notes?: string;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(200)
  location?: string;

  @IsOptional()
  @IsISO8601({ strict: true })
  startsAt?: string;

  /** null removes the end time. */
  @IsOptional()
  @IsISO8601({ strict: true })
  endsAt?: string | null;

  @IsOptional()
  @IsEnum(MeetingStatus)
  status?: MeetingStatus;

  /** null removes the project. */
  @IsOptional()
  @IsUUID()
  projectId?: string | null;
}

export class AddParticipantDto {
  @IsUUID()
  userId!: string;
}

export class AgendaItemDto {
  @Transform(trim)
  @IsString()
  @MinLength(1)
  @MaxLength(MAX_MEETING_TITLE)
  title!: string;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(MAX_MEETING_TEXT)
  notes?: string;
}

export class UpdateAgendaItemDto {
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MinLength(1)
  @MaxLength(MAX_MEETING_TITLE)
  title?: string;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(MAX_MEETING_TEXT)
  notes?: string;
}

export class DecisionDto {
  @Transform(trim)
  @IsString()
  @MinLength(1)
  @MaxLength(MAX_MEETING_TITLE)
  title!: string;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(MAX_MEETING_TEXT)
  description?: string;
}

export class UpdateDecisionDto {
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MinLength(1)
  @MaxLength(MAX_MEETING_TITLE)
  title?: string;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(MAX_MEETING_TEXT)
  description?: string;
}
