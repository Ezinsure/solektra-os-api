import { UnprocessableEntityException } from "@nestjs/common";
import type { BugResolution, WorkHistoryType, WorkKind, WorkPriority, WorkStatus } from "@prisma/client";

/**
 * Every workflow rule for tickets lives in this file so the rules are readable in one place
 * and can be tested without a database.
 */

export const TASK_STATUSES: readonly WorkStatus[] = ["BACKLOG", "TODO", "IN_PROGRESS", "IN_REVIEW", "DONE", "BLOCKED"];
export const BUG_STATUSES: readonly WorkStatus[] = [
  "REPORTED",
  "CONFIRMED",
  "IN_PROGRESS",
  "IN_REVIEW",
  "RESOLVED",
  "CLOSED",
  "BLOCKED",
];
export const COMPLETE_STATUSES: readonly WorkStatus[] = ["DONE", "RESOLVED", "CLOSED"];

export const MIN_REASON_LENGTH = 3;

export function statusesFor(kind: WorkKind): readonly WorkStatus[] {
  return kind === "BUG" ? BUG_STATUSES : TASK_STATUSES;
}

export function isComplete(status: WorkStatus): boolean {
  return COMPLETE_STATUSES.includes(status);
}

export interface WorkSnapshot {
  kind: WorkKind;
  title: string;
  description: string | null;
  status: WorkStatus;
  priority: WorkPriority;
  complexity: number;
  rank: number;
  dueDate: Date | null;
  assigneeId: string | null;
  completedAt: Date | null;
  blockedReason: string | null;
  resolution: BugResolution | null;
  sprintId?: string | null;
  sprint?: { name: string } | null;
}

export interface WorkPatch {
  title?: string;
  description?: string | null;
  status?: WorkStatus;
  priority?: WorkPriority;
  assigneeId?: string | null;
  dueDate?: string | null;
  complexity?: number;
  rank?: number;
  resolution?: BugResolution;
  reason?: string;
  /** null returns the ticket to the backlog. */
  sprintId?: string | null;
  /** The name of the target sprint, looked up by the caller so history can name it. */
  sprintName?: string | null;
}

export interface HistoryEntry {
  type: WorkHistoryType;
  fromValue: string | null;
  toValue: string | null;
  fromUserId: string | null;
  toUserId: string | null;
  reason: string | null;
}

/** The columns that really change, already normalised for storage. */
export interface WorkChanges {
  title?: string;
  description?: string | null;
  status?: WorkStatus;
  priority?: WorkPriority;
  assigneeId?: string | null;
  dueDate?: string | null;
  complexity?: number;
  rank?: number;
  resolution?: BugResolution;
  blockedReason?: string | null;
  sprintId?: string | null;
  /** "set" stamps the completion time, "clear" removes it. */
  completion?: "set" | "clear";
}

export interface WorkPlan {
  changes: WorkChanges;
  history: HistoryEntry[];
}

export function dateKey(value: Date | null): string | null {
  return value ? value.toISOString().slice(0, 10) : null;
}

function entry(type: WorkHistoryType, fromValue: string | null, toValue: string | null, reason: string | null = null): HistoryEntry {
  return { type, fromValue, toValue, fromUserId: null, toUserId: null, reason };
}

/** Validates a status move for the ticket kind and returns the reason to record, if any. */
export function assertStatusMove(kind: WorkKind, from: WorkStatus, to: WorkStatus, reason: string | undefined): string | null {
  if (!statusesFor(kind).includes(to)) {
    throw new UnprocessableEntityException("That status is not valid for this work item.");
  }
  const trimmed = reason?.trim() || null;
  if (to === "BLOCKED" && (!trimmed || trimmed.length < MIN_REASON_LENGTH)) {
    throw new UnprocessableEntityException("Say why this work is blocked.");
  }
  if (kind === "BUG" && to === "CLOSED" && from !== "RESOLVED") {
    throw new UnprocessableEntityException("A bug can only be closed after it has been resolved.");
  }
  return trimmed;
}

/**
 * Compares the stored ticket with the requested patch and returns only what really changes,
 * plus the history entries that describe those changes. Throws when a rule is broken.
 */
export function planWorkChange(item: WorkSnapshot, patch: WorkPatch): WorkPlan {
  const changes: WorkChanges = {};
  const history: HistoryEntry[] = [];

  if (patch.title !== undefined && patch.title !== item.title) {
    changes.title = patch.title;
    history.push(entry("TITLE", item.title, patch.title));
  }
  if (patch.description !== undefined) {
    const next = patch.description?.trim() ? patch.description : null;
    if (next !== item.description) changes.description = next;
  }
  if (patch.priority !== undefined && patch.priority !== item.priority) {
    changes.priority = patch.priority;
    history.push(entry("PRIORITY", item.priority, patch.priority));
  }
  if (patch.complexity !== undefined && patch.complexity !== item.complexity) {
    changes.complexity = patch.complexity;
    history.push(entry("COMPLEXITY", String(item.complexity), String(patch.complexity)));
  }
  if (patch.dueDate !== undefined && patch.dueDate !== dateKey(item.dueDate)) {
    changes.dueDate = patch.dueDate;
    history.push(entry("DUE_DATE", dateKey(item.dueDate), patch.dueDate));
  }
  if (patch.rank !== undefined && patch.rank !== item.rank) {
    changes.rank = patch.rank;
  }
  if (patch.resolution !== undefined && patch.resolution !== item.resolution) {
    changes.resolution = patch.resolution;
  }
  if (patch.assigneeId !== undefined && patch.assigneeId !== item.assigneeId) {
    changes.assigneeId = patch.assigneeId;
    history.push({
      type: "ASSIGNEE",
      fromValue: null,
      toValue: null,
      fromUserId: item.assigneeId,
      toUserId: patch.assigneeId,
      reason: null,
    });
  }
  let status = patch.status;
  let statusReason = patch.reason;
  if (patch.sprintId !== undefined && patch.sprintId !== (item.sprintId ?? null)) {
    changes.sprintId = patch.sprintId;
    history.push(entry("SPRINT", item.sprint?.name ?? null, patch.sprintId ? (patch.sprintName ?? null) : null));
    // A task entering a sprint is ready to start, and one leaving it returns to the backlog. Bugs keep their stage.
    if (status === undefined && item.kind === "TASK") {
      if (patch.sprintId && item.status === "BACKLOG") {
        status = "TODO";
        statusReason = "Added to a sprint";
      } else if (!patch.sprintId && item.status === "TODO") {
        status = "BACKLOG";
        statusReason = "Removed from a sprint";
      }
    }
  }
  if (status !== undefined && status !== item.status) {
    const reason = assertStatusMove(item.kind, item.status, status, statusReason);
    changes.status = status;
    changes.blockedReason = status === "BLOCKED" ? reason : null;
    changes.completion = isComplete(status) ? (item.completedAt ? undefined : "set") : "clear";
    history.push(entry("STATUS", item.status, status, reason));
  }

  return { changes, history };
}

/** Plain-language description of a history entry, used by feeds that show a single line. */
export function describeHistory(
  entryRow: Pick<HistoryEntry, "type" | "fromValue" | "toValue" | "reason">,
  names: { from?: string | null; to?: string | null } = {},
): string {
  const label = (value: string | null) => (value ? value.replaceAll("_", " ").toLowerCase() : "none");
  switch (entryRow.type) {
    case "CREATED":
      return "Created this work item.";
    case "STATUS":
      return `Moved from ${label(entryRow.fromValue)} to ${label(entryRow.toValue)}.`;
    case "ASSIGNEE":
      return names.to ? `Assigned to ${names.to}.` : "Removed the assignee.";
    case "PRIORITY":
      return `Priority changed from ${label(entryRow.fromValue)} to ${label(entryRow.toValue)}.`;
    case "DUE_DATE":
      return entryRow.toValue ? `Due date set to ${entryRow.toValue}.` : "Removed the due date.";
    case "COMPLEXITY":
      return `Complexity changed from ${entryRow.fromValue} to ${entryRow.toValue}.`;
    case "TITLE":
      return "Renamed this work item.";
    case "SPRINT":
      if (entryRow.toValue && entryRow.fromValue) return `Moved from ${entryRow.fromValue} to ${entryRow.toValue}.`;
      return entryRow.toValue ? `Added to ${entryRow.toValue}.` : `Removed from ${entryRow.fromValue ?? "its sprint"}.`;
  }
}
