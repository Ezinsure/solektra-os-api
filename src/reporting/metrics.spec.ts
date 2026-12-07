import { assessProject } from "./metrics";

describe("project health", () => {
  const now = new Date("2026-12-07T10:00:00.000Z");

  it("does not treat a large open backlog as unhealthy", () => {
    const result = assessProject({
      status: "ACTIVE",
      healthOverride: null,
      healthNote: null,
      now,
      items: Array.from({ length: 12 }, () => ({
        status: "BACKLOG" as const,
        priority: "MEDIUM" as const,
        dueDate: null,
        complexity: 2,
      })),
    });
    expect(result.health).toBe("HEALTHY");
    expect(result.progress).toBe(0);
  });

  it("marks critical overdue work as delayed and weights progress by complexity", () => {
    const result = assessProject({
      status: "ACTIVE",
      healthOverride: null,
      healthNote: null,
      now,
      items: [
        { status: "DONE", priority: "MEDIUM", dueDate: null, complexity: 5 },
        { status: "TODO", priority: "HIGH", dueDate: new Date("2026-12-01T00:00:00.000Z"), complexity: 5 },
      ],
    });
    expect(result.automatic).toBe("DELAYED");
    expect(result.progress).toBe(50);
  });

  it("keeps a manual assessment without hiding the calculated factors", () => {
    const result = assessProject({
      status: "ACTIVE",
      healthOverride: "AT_RISK",
      healthNote: "Waiting on an external vendor.",
      now,
      items: [],
    });
    expect(result.health).toBe("AT_RISK");
    expect(result.automatic).toBe("HEALTHY");
    expect(result.factors[0]).toContain("Waiting on an external vendor.");
  });
});
