import { UnprocessableEntityException } from "@nestjs/common";
import { kigaliDateKey, parseKigaliDate } from "./time";

export const MAX_RANGE_DAYS = 180;
const DAY = 24 * 60 * 60 * 1000;

export interface Range {
  from: Date;
  to: Date;
  fromKey: string;
  toKey: string;
  /** Number of Kigali calendar days in the range, counting both ends. */
  days: number;
}

function parseKey(value: string): Date {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || kigaliDateKey(parseKigaliDate(value)) !== value) {
    throw new UnprocessableEntityException("Dates use the form YYYY-MM-DD and must be real calendar days.");
  }
  return parseKigaliDate(value);
}

/** A reporting period in whole Kigali days. It defaults to the last 30 days and never exceeds 180. */
export function resolveRange(from?: string, to?: string, now = new Date()): Range {
  const toKey = to ?? kigaliDateKey(now);
  parseKey(toKey);
  const fromKey = from ?? kigaliDateKey(new Date(parseKigaliDate(toKey).getTime() - 29 * DAY));
  const start = parseKey(fromKey);
  const end = parseKigaliDate(toKey, true);
  if (start.getTime() > end.getTime()) throw new UnprocessableEntityException("The start date must not be after the end date.");
  const days = Math.round((end.getTime() + 1 - start.getTime()) / DAY);
  if (days > MAX_RANGE_DAYS) throw new UnprocessableEntityException(`Choose a period of at most ${MAX_RANGE_DAYS} days.`);
  return { from: start, to: end, fromKey, toKey, days };
}

/** The period of the same length that ends just before this one starts. */
export function previousRange(range: Range): Range {
  const end = new Date(range.from.getTime() - 1);
  const start = new Date(range.from.getTime() - range.days * DAY);
  return { from: start, to: end, fromKey: kigaliDateKey(start), toKey: kigaliDateKey(end), days: range.days };
}

/** Monday of the week that contains the date, in Africa/Kigali, as YYYY-MM-DD. */
export function weekStartKey(date: Date): string {
  return shiftKey(kigaliDateKey(date), 0, true);
}

function shiftKey(key: string, days: number, toMonday = false): string {
  const [year, month, day] = key.split("-").map(Number);
  const utc = new Date(Date.UTC(year, month - 1, day));
  if (toMonday) {
    const weekday = utc.getUTCDay();
    utc.setUTCDate(utc.getUTCDate() + (weekday === 0 ? -6 : 1 - weekday));
  }
  utc.setUTCDate(utc.getUTCDate() + days);
  return utc.toISOString().slice(0, 10);
}

export function dayKeys(range: Range): string[] {
  const keys: string[] = [];
  for (let key = range.fromKey; key <= range.toKey; key = shiftKey(key, 1)) keys.push(key);
  return keys;
}

export function weekKeys(range: Range): string[] {
  const keys: string[] = [];
  for (let key = weekStartKey(range.from); key <= range.toKey; key = shiftKey(key, 7)) keys.push(key);
  return keys;
}

/** The weeks ending with the one that holds `toKey`, oldest first. */
export function lastWeeks(toKey: string, count: number): string[] {
  const last = shiftKey(toKey, 0, true);
  return Array.from({ length: count }, (_, index) => shiftKey(last, -7 * (count - 1 - index)));
}

export const FLOW_STAGES = ["backlog", "todo", "progress", "review", "blocked", "done"] as const;
export type FlowStage = (typeof FLOW_STAGES)[number];

const STAGE_OF: Record<string, FlowStage> = {
  BACKLOG: "backlog",
  REPORTED: "backlog",
  TODO: "todo",
  CONFIRMED: "todo",
  IN_PROGRESS: "progress",
  IN_REVIEW: "review",
  BLOCKED: "blocked",
  DONE: "done",
  RESOLVED: "done",
  CLOSED: "done",
};

export function stageOf(status: string): FlowStage {
  return STAGE_OF[status] ?? "todo";
}

export type FlowDay = { date: string } & Record<FlowStage, number>;

/** Counts of tickets per stage for every day. A day with no tickets in a stage shows zero. */
export function pivotFlow(rows: Array<{ day: string; status: string; count: number }>, days: string[]): FlowDay[] {
  const byDay = new Map<string, FlowDay>(days.map((date) => [date, { date, backlog: 0, todo: 0, progress: 0, review: 0, blocked: 0, done: 0 }]));
  for (const row of rows) {
    const entry = byDay.get(row.day);
    if (entry) entry[stageOf(row.status)] += row.count;
  }
  return days.map((date) => byDay.get(date)!);
}

/** A straight line from the committed total on day one to zero on the last day. */
export function idealBurndown(total: number, days: string[]): Array<{ date: string; ideal: number }> {
  const last = Math.max(1, days.length - 1);
  return days.map((date, index) => ({ date, ideal: Math.round((total * (1 - index / last)) * 10) / 10 }));
}

export function round1(value: number | null | undefined): number | null {
  return value === null || value === undefined || Number.isNaN(value) ? null : Math.round(value * 10) / 10;
}

/** Fills the weeks in a period so a week with no activity shows zero. */
export function fillWeeks<T extends { period: string }>(keys: string[], rows: T[], empty: Omit<T, "period">): T[] {
  const byWeek = new Map(rows.map((row) => [row.period, row]));
  return keys.map((period) => byWeek.get(period) ?? ({ period, ...empty } as T));
}
