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

  describe("sprints", () => {
    const backlogTask = { ...task, status: "BACKLOG" as const, sprintId: null, sprint: null };

    it("records a sprint entry that names the old and new sprint", () => {
      const inSprint = { ...task, sprintId: "s1", sprint: { name: "Sprint 1" } };
      const plan = planWorkChange(inSprint, { sprintId: "s2", sprintName: "Sprint 2" });
      expect(plan.changes.sprintId).toBe("s2");
      expect(plan.history).toEqual([expect.objectContaining({ type: "SPRINT", fromValue: "Sprint 1", toValue: "Sprint 2" })]);
    });

    it("starts a backlog task when it joins a sprint, and says why", () => {
      const plan = planWorkChange(backlogTask, { sprintId: "s1", sprintName: "Sprint 1" });
      expect(plan.changes.status).toBe("TODO");
      expect(plan.history.map((entry) => entry.type)).toEqual(["SPRINT", "STATUS"]);
      expect(plan.history[1].reason).toBe("Added to a sprint");
    });

    it("returns a to-do task to the backlog when it leaves its sprint, but leaves other stages alone", () => {
      const todo = { ...task, sprintId: "s1", sprint: { name: "Sprint 1" } };
      expect(planWorkChange(todo, { sprintId: null }).changes.status).toBe("BACKLOG");
      const started = { ...todo, status: "IN_PROGRESS" as const };
      expect(planWorkChange(started, { sprintId: null }).changes.status).toBeUndefined();
    });

    it("keeps the stage of a bug and any status the caller asked for", () => {
      expect(planWorkChange({ ...bug, sprintId: null, sprint: null }, { sprintId: "s1", sprintName: "Sprint 1" }).changes.status).toBeUndefined();
      expect(planWorkChange(backlogTask, { sprintId: "s1", sprintName: "Sprint 1", status: "IN_PROGRESS" }).changes.status).toBe("IN_PROGRESS");
    });

    it("does nothing when the sprint is unchanged", () => {
      const inSprint = { ...task, sprintId: "s1", sprint: { name: "Sprint 1" } };
      expect(planWorkChange(inSprint, { sprintId: "s1", sprintName: "Sprint 1" }).history).toEqual([]);
    });
  });
});
