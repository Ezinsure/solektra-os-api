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
  let automatic: ProjectHealth = "HEALTHY";
  if (input.status === "COMPLETED" || input.status === "ARCHIVED") automatic = "COMPLETED";
  else if (input.status === "ON_HOLD") automatic = "ON_HOLD";
  else if (overdue.some(severe) || blocked.some(severe)) automatic = "DELAYED";
  else if (overdue.length > 0 || blocked.length > 0) automatic = "AT_RISK";

  const completedComplexity = input.items.filter((item) => COMPLETE.has(item.status)).reduce((sum, item) => sum + item.complexity, 0);
  const totalComplexity = input.items.reduce((sum, item) => sum + item.complexity, 0);
  const factors = [
    `${open.length} open items are not used as a health signal`,
    `${overdue.length} overdue items`,
    `${blocked.length} blocked items`,
    overdue.some(severe) || blocked.some(severe)
      ? "Critical or high-priority overdue or blocked work is present"
      : "No critical or high-priority overdue or blocked work",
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
    progress: progressPercent(completedComplexity, totalComplexity),
    openCount: open.length,
    overdueCount: overdue.length,
    blockedCount: blocked.length,
  };
}
