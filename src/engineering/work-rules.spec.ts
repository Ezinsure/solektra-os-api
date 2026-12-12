import { UnprocessableEntityException } from "@nestjs/common";
import { describe, expect, it } from "vitest";
import { planWorkChange, WorkSnapshot } from "./work-rules";

const task: WorkSnapshot = {
  kind: "TASK",
  title: "Build the board",
  description: null,
  status: "TODO",
  priority: "MEDIUM",
  complexity: 2,
  rank: 0,
  dueDate: new Date("2026-12-20"),
  assigneeId: null,
  completedAt: null,
  blockedReason: null,
  resolution: "NONE",
};

const bug: WorkSnapshot = { ...task, kind: "BUG", status: "REPORTED" };

describe("planWorkChange", () => {
  it("returns nothing when the patch matches the ticket", () => {
    const plan = planWorkChange(task, { status: "TODO", title: "Build the board", dueDate: "2026-12-20" });
    expect(plan.changes).toEqual({});
    expect(plan.history).toEqual([]);
  });

  it("records one history entry per tracked field", () => {
    const plan = planWorkChange(task, {
      status: "IN_PROGRESS",
      priority: "HIGH",
      complexity: 5,
      assigneeId: "user-1",
      dueDate: null,
      title: "Build the kanban board",
    });
    expect(plan.history.map((entry) => entry.type).sort()).toEqual(
      ["ASSIGNEE", "COMPLEXITY", "DUE_DATE", "PRIORITY", "STATUS", "TITLE"].sort(),
    );
    const status = plan.history.find((entry) => entry.type === "STATUS");
    expect(status).toMatchObject({ fromValue: "TODO", toValue: "IN_PROGRESS" });
    const assignee = plan.history.find((entry) => entry.type === "ASSIGNEE");
    expect(assignee).toMatchObject({ fromUserId: null, toUserId: "user-1" });
    const due = plan.history.find((entry) => entry.type === "DUE_DATE");
    expect(due).toMatchObject({ fromValue: "2026-12-20", toValue: null });
  });

  it("does not record history for description or rank changes", () => {
    const plan = planWorkChange(task, { description: "More detail", rank: 4 });
    expect(plan.changes).toMatchObject({ description: "More detail", rank: 4 });
    expect(plan.history).toEqual([]);
  });

  it("stamps completion when a task is done and clears it when reopened", () => {
    expect(planWorkChange(task, { status: "DONE" }).changes.completion).toBe("set");
    const done = { ...task, status: "DONE" as const, completedAt: new Date() };
    expect(planWorkChange(done, { status: "IN_PROGRESS" }).changes.completion).toBe("clear");
  });

  it("requires a reason to block work and keeps it", () => {
    expect(() => planWorkChange(task, { status: "BLOCKED" })).toThrow(UnprocessableEntityException);
    expect(() => planWorkChange(task, { status: "BLOCKED", reason: " ok" })).toThrow(UnprocessableEntityException);
    const plan = planWorkChange(task, { status: "BLOCKED", reason: "Waiting for the API contract" });
    expect(plan.changes.blockedReason).toBe("Waiting for the API contract");
    expect(plan.history[0]).toMatchObject({ type: "STATUS", reason: "Waiting for the API contract" });
  });

  it("clears the blocked reason when work moves on", () => {
    const blocked = { ...task, status: "BLOCKED" as const, blockedReason: "Waiting" };
    expect(planWorkChange(blocked, { status: "IN_PROGRESS" }).changes.blockedReason).toBeNull();
  });

  it("rejects statuses that do not belong to the ticket kind", () => {
    expect(() => planWorkChange(task, { status: "RESOLVED" })).toThrow(UnprocessableEntityException);
    expect(() => planWorkChange(bug, { status: "BACKLOG" })).toThrow(UnprocessableEntityException);
  });

  it("closes a bug only from resolved", () => {
    expect(() => planWorkChange(bug, { status: "CLOSED" })).toThrow(UnprocessableEntityException);
    const resolved = { ...bug, status: "RESOLVED" as const, completedAt: new Date() };
    const plan = planWorkChange(resolved, { status: "CLOSED" });
    expect(plan.changes.status).toBe("CLOSED");
    expect(plan.changes.completion).toBeUndefined();
  });

  it("treats a blank description as no description", () => {
    expect(planWorkChange({ ...task, description: "Old" }, { description: "  " }).changes.description).toBeNull();
  });
});
