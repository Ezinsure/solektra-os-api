import { ProjectHealth, ProjectStatus, WorkPriority, WorkStatus } from "@prisma/client";
import { kigaliStartOfDay } from "./time";

const COMPLETE = new Set<WorkStatus>(["DONE", "RESOLVED", "CLOSED"]);

export interface MetricDefinition {
  name: string;
  purpose: string;
  calculation: string;
  source: string;
  period: string;
  department: string;
  limitations: string;
}

export const METRIC_DEFINITIONS: MetricDefinition[] = [
  {
    name: "Active projects",
    purpose: "Show work that Engineering is currently delivering.",
    calculation: "Count of projects whose status is ACTIVE.",
    source: "projects",
    period: "Current snapshot.",
    department: "Engineering",
    limitations: "Planning and on-hold projects are excluded.",
  },
  {
    name: "Overdue work",
    purpose: "Show committed work that missed its due date.",
    calculation: "Work items with a due date before today in Africa/Kigali that are not DONE, RESOLVED, or CLOSED.",
    source: "work_items",
    period: "Current snapshot. Today begins at 00:00 Africa/Kigali.",
    department: "Engineering",
    limitations: "Items without a due date are not overdue.",
  },
  {
    name: "Completed work",
    purpose: "Show work finished during the selected period.",
    calculation: "Work items whose completion timestamp falls in the selected Africa/Kigali date range.",
    source: "work_items.completed_at",
    period: "Selected range, defaulting to the last 30 Kigali days.",
    department: "Engineering",
    limitations: "Completion time is recorded when status becomes DONE, RESOLVED, or CLOSED.",
  },
  {
    name: "Blocked work",
    purpose: "Show work that cannot proceed.",
    calculation: "Work items whose status is BLOCKED.",
    source: "work_items",
    period: "Current snapshot.",
    department: "Engineering",
    limitations: "A blocked item stays visible until its status changes.",
  },
  {
    name: "Delivery reliability",
    purpose: "Show whether finished work met its agreed date.",
    calculation: "Completed items with a due date that were completed on or before that date, divided by completed items that had a due date.",
    source: "work_items",
    period: "Items completed during the selected range.",
    department: "Engineering",
    limitations: "Items without a due date are excluded. This is not an individual performance score.",
  },
  {
    name: "Project progress",
    purpose: "Show how much of a project's estimated effort is finished.",
    calculation: "Sum of complexity for completed items divided by the sum of complexity for all items in the project.",
    source: "work_items.complexity",
    period: "Current snapshot.",
    department: "Engineering",
    limitations: "Complexity defaults to 2. Open task count is not the progress measure.",
  },
  {
    name: "Project health",
    purpose: "Summarize delivery risk without treating a large backlog as failure.",
    calculation:
      "Completed or archived projects are Completed. On-hold projects are On Hold. Incomplete critical or high-priority overdue or blocked work makes a project Delayed. Any other overdue or blocked work makes it At Risk. Otherwise it is Healthy. A recorded manual assessment replaces the automatic label and keeps the factors visible.",
    source: "projects and work_items",
    period: "Current snapshot.",
    department: "Engineering",
    limitations: "The number of open tasks does not change the health label.",
  },
  {
    name: "Open and closed tickets",
    purpose: "Show how much work remains and how much is finished.",
    calculation: "Closed tickets are DONE, RESOLVED, or CLOSED. Every other ticket, including the backlog, is open.",
    source: "work_items",
    period: "Current snapshot.",
    department: "Engineering",
    limitations: "A large backlog is open work. It is not a sign of poor delivery.",
  },
  {
    name: "Created versus resolved",
    purpose: "Show whether work is arriving faster than it is finished.",
    calculation: "Tickets created in each Kigali week against tickets completed in that week. Weeks start on Monday.",
    source: "work_items.created_at and completed_at",
    period: "Selected range, defaulting to the last 30 Kigali days.",
    department: "Engineering",
    limitations: "A ticket that is reopened and finished again counts as completed in the week of its latest completion.",
  },
  {
    name: "Cumulative flow",
    purpose: "Show how many tickets sit in each stage over time, and where work builds up.",
    calculation: "For each Kigali day, the stage each ticket held at the end of that day, from the stage history. Stages: Backlog (Backlog, Reported), To do (To do, Confirmed), In progress, In review, Blocked, Done (Done, Resolved, Closed).",
    source: "work_item_history",
    period: "Selected range.",
    department: "Engineering",
    limitations: "It describes flow, not people. Tickets created before stage history existed start from their creation entry.",
  },
  {
    name: "Cycle time",
    purpose: "Show how long work takes once it has started.",
    calculation: "Days from the first time a ticket entered In progress to its latest completion. Reported as the median and the 85th percentile for tickets completed in the range, with each ticket shown.",
    source: "work_item_history and work_items.completed_at",
    period: "Tickets completed in the selected range.",
    department: "Engineering",
    limitations: "Tickets that were finished without ever being In progress are left out and counted separately. Size varies, so read it next to complexity.",
  },
  {
    name: "Lead time",
    purpose: "Show how long a request waits from creation to completion.",
    calculation: "Median days from creation to completion for tickets completed in the range.",
    source: "work_items",
    period: "Tickets completed in the selected range.",
    department: "Engineering",
    limitations: "It includes time in the backlog, which the team may choose deliberately.",
  },
  {
    name: "Time in stage",
    purpose: "Show where tickets wait.",
    calculation: "For every visit to a stage that ended in the range, the time until the ticket moved on. Reported as the median and the average per stage. Finished stages are not timed.",
    source: "work_item_history",
    period: "Visits that ended in the selected range.",
    department: "Engineering",
    limitations: "A ticket that has not left its stage yet is not counted until it does.",
  },
  {
    name: "Work in progress",
    purpose: "Show how much work is under way at once.",
    calculation: "Tickets in In progress and In review now, and tickets that are Blocked.",
    source: "work_items",
    period: "Current snapshot.",
    department: "Engineering",
    limitations: "It does not say whether the amount is right for the team.",
  },
  {
    name: "Blocked-ticket age",
    purpose: "Show blocked work that has waited a long time.",
    calculation: "Days since the ticket last entered Blocked.",
    source: "work_item_history",
    period: "Current snapshot.",
    department: "Engineering",
    limitations: "The reason for the block is on the ticket. A long block is a prompt to look, not a fault.",
  },
  {
    name: "Sprint burndown",
    purpose: "Show whether the active sprint is on course.",
    calculation: "Points of the tickets now in the sprint that are not yet finished at the end of each day, against a straight line from the total to zero.",
    source: "work_items and sprints",
    period: "From the sprint's start date to today.",
    department: "Engineering",
    limitations: "A ticket added after the start counts from the first day, because additions are not dated.",
  },
  {
    name: "Team workload",
    purpose: "Show how open work is spread across a team.",
    calculation: "For each member, tickets and points that are open, in progress or review, blocked, and overdue. Members are listed by name.",
    source: "work_items",
    period: "Current snapshot.",
    department: "Engineering",
    limitations: "It shows load only. It is not a performance score, and it is never ordered by amount of work.",
  },
  {
    name: "Individual delivery insight",
    purpose: "Give a person and the people who support them a balanced picture of delivery, against the person's own history.",
    calculation: "Shown together: finished tickets and points, average complexity and tickets of high complexity, share of dated tickets finished on time, median cycle time, tickets reopened, median time tickets waited in review, and current ownership (open, blocked, overdue, and with no change in 14 days). Each is set beside the previous period of the same length, with twelve weekly points.",
    source: "work_items and work_item_history",
    period: "Selected range and the period before it.",
    department: "Engineering",
    limitations: "There is no combined score and no ranking, and people must not be compared with each other. Finished-ticket counts depend on how work was split. Viewing it needs its own permission and is recorded in the audit log.",
  },
];

export interface HealthItem {
  status: WorkStatus;
  priority: WorkPriority;
  dueDate: Date | null;
  complexity: number;
}

/** Share of estimated effort (complexity) that is finished, or null when nothing is estimated. */
export function progressPercent(completedComplexity: number, totalComplexity: number): number | null {
  return totalComplexity === 0 ? null : Math.round((completedComplexity / totalComplexity) * 100);
}

export interface HealthCounts {
  status: ProjectStatus;
  healthOverride: ProjectHealth | null;
  healthNote: string | null;
  /** Items that are not finished. */
  open: number;
  overdue: number;
  blocked: number;
  /** Open critical or high-priority items that are overdue or blocked. */
  severe: number;
  /** Complexity of finished items and of all items. */
  completedComplexity: number;
  totalComplexity: number;
}

/** Health, factors, and progress from counts. The database produces the counts, so no ticket is loaded. */
export function assessFromCounts(input: HealthCounts) {
  let automatic: ProjectHealth = "HEALTHY";
  if (input.status === "COMPLETED" || input.status === "ARCHIVED") automatic = "COMPLETED";
  else if (input.status === "ON_HOLD") automatic = "ON_HOLD";
  else if (input.severe > 0) automatic = "DELAYED";
  else if (input.overdue > 0 || input.blocked > 0) automatic = "AT_RISK";

  const factors = [
    `${input.open} open items are not used as a health signal`,
    `${input.overdue} overdue items`,
    `${input.blocked} blocked items`,
    input.severe > 0 ? "Critical or high-priority overdue or blocked work is present" : "No critical or high-priority overdue or blocked work",
  ];
  if (input.healthOverride && input.healthNote) {
    factors.unshift(`Manual assessment: ${input.healthNote}`);
  }
  return {
    health: input.healthOverride ?? automatic,
    automatic,
    override: input.healthOverride,
    note: input.healthNote,
    factors,
    progress: progressPercent(input.completedComplexity, input.totalComplexity),
    openCount: input.open,
    overdueCount: input.overdue,
    blockedCount: input.blocked,
  };
}

export function assessProject(input: {
  status: ProjectStatus;
  healthOverride: ProjectHealth | null;
  healthNote: string | null;
  items: HealthItem[];
  now?: Date;
}) {
  const today = kigaliStartOfDay(input.now);
  const open = input.items.filter((item) => !COMPLETE.has(item.status));
  const overdue = open.filter((item) => item.dueDate && item.dueDate < today);
  const blocked = open.filter((item) => item.status === "BLOCKED");
  const severe = (item: HealthItem) => item.priority === "CRITICAL" || item.priority === "HIGH";
  return assessFromCounts({
    status: input.status,
    healthOverride: input.healthOverride,
    healthNote: input.healthNote,
    open: open.length,
    overdue: overdue.length,
    blocked: blocked.length,
    severe: open.filter((item) => severe(item) && (item.status === "BLOCKED" || (item.dueDate !== null && item.dueDate < today))).length,
    completedComplexity: input.items.filter((item) => COMPLETE.has(item.status)).reduce((sum, item) => sum + item.complexity, 0),
    totalComplexity: input.items.reduce((sum, item) => sum + item.complexity, 0),
  });
}