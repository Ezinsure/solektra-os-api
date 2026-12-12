import type { WorkHistoryType } from "@prisma/client";
import { describeHistory } from "./work-rules";

interface ActivityRow {
  type: WorkHistoryType;
  fromValue: string | null;
  toValue: string | null;
  reason: string | null;
  toUser: { firstName: string; lastName: string } | null;
  workItem: { number: number; project: { key: string } };
}

/** One-line description of a ticket change for activity feeds, prefixed with the ticket reference. */
export function describeActivity(row: ActivityRow): string {
  const reference = `${row.workItem.project.key}-${row.workItem.number}`;
  const to = row.toUser ? `${row.toUser.firstName} ${row.toUser.lastName}` : null;
  return `${reference}: ${describeHistory(row, { to })}`;
}
