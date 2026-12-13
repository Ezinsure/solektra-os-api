import { Prisma } from "@prisma/client";

/** Statuses that count as finished. */
export const DONE = Prisma.sql`('DONE', 'RESOLVED', 'CLOSED')`;

export type Scope = "all" | string[];

/** A stored UTC timestamp as local Africa/Kigali time. `column` is always a constant written in this module. */
export function local(column: string): Prisma.Sql {
  return Prisma.raw(`((${column} AT TIME ZONE 'UTC') AT TIME ZONE 'Africa/Kigali')`);
}

/** A JavaScript date as the UTC wall time that the database stores. */
export function stamp(date: Date): Prisma.Sql {
  return Prisma.sql`${date.toISOString()}::timestamp`;
}

/** Limits a query to the departments the caller may see. */
export function inDepartments(scope: Scope, column: string): Prisma.Sql {
  return scope === "all" ? Prisma.sql`TRUE` : Prisma.sql`${Prisma.raw(column)} = ANY(${scope}::uuid[])`;
}

/** The moment a due date ends, as the UTC wall time the database stores. A ticket finished before it was on time. */
export function dueEnd(column: string): Prisma.Sql {
  return Prisma.raw(`((((${column})::timestamp + interval '1 day') AT TIME ZONE 'Africa/Kigali') AT TIME ZONE 'UTC')`);
}
