import { dayKeys, fillWeeks, idealBurndown, lastWeeks, pivotFlow, previousRange, resolveRange, stageOf, weekKeys, weekStartKey } from "./flow";

describe("reporting periods", () => {
  const now = new Date("2026-12-13T10:00:00.000Z");

  it("defaults to the last 30 Kigali days", () => {
    const range = resolveRange(undefined, undefined, now);
    expect(range.toKey).toBe("2026-12-13");
    expect(range.fromKey).toBe("2026-11-14");
    expect(range.days).toBe(30);
  });

  it("starts at Kigali midnight, which is 22:00 UTC the day before", () => {
    const range = resolveRange("2026-12-01", "2026-12-07", now);
    expect(range.from.toISOString()).toBe("2026-11-30T22:00:00.000Z");
    expect(range.to.toISOString()).toBe("2026-12-07T21:59:59.999Z");
    expect(range.days).toBe(7);
  });

  it("rejects malformed, impossible, reversed, and oversized periods", () => {
    expect(() => resolveRange("12/01/2026", undefined, now)).toThrow(/YYYY-MM-DD/);
    expect(() => resolveRange("2026-02-31", "2026-03-01", now)).toThrow(/real calendar/);
    expect(() => resolveRange("2026-12-10", "2026-12-01", now)).toThrow(/not be after/);
    expect(() => resolveRange("2026-01-01", "2026-12-01", now)).toThrow(/at most 180/);
  });

  it("builds the period of equal length just before", () => {
    const previous = previousRange(resolveRange("2026-12-08", "2026-12-14", now));
    expect(previous.fromKey).toBe("2026-12-01");
    expect(previous.toKey).toBe("2026-12-07");
    expect(previous.days).toBe(7);
  });

  it("lists days and Monday-based weeks", () => {
    const range = resolveRange("2026-12-10", "2026-12-16", now);
    expect(dayKeys(range)).toHaveLength(7);
    expect(weekKeys(range)).toEqual(["2026-12-07", "2026-12-14"]);
    expect(weekStartKey(new Date("2026-12-13T10:00:00.000Z"))).toBe("2026-12-07");
    expect(lastWeeks("2026-12-13", 3)).toEqual(["2026-11-23", "2026-11-30", "2026-12-07"]);
  });

  it("puts a ticket finished late on Sunday night in the Kigali Monday", () => {
    // 23:00 UTC on Sunday is 01:00 on Monday in Kigali.
    expect(weekStartKey(new Date("2026-12-13T23:00:00.000Z"))).toBe("2026-12-14");
  });
});

describe("flow data", () => {
  it("groups statuses into stages", () => {
    expect(stageOf("REPORTED")).toBe("backlog");
    expect(stageOf("RESOLVED")).toBe("done");
    expect(stageOf("IN_REVIEW")).toBe("review");
  });

  it("fills days and sums statuses that share a stage", () => {
    const flow = pivotFlow(
      [
        { day: "2026-12-01", status: "DONE", count: 2 },
        { day: "2026-12-01", status: "CLOSED", count: 1 },
        { day: "2026-12-02", status: "TODO", count: 4 },
      ],
      ["2026-12-01", "2026-12-02", "2026-12-03"],
    );
    expect(flow.map((day) => day.done)).toEqual([3, 0, 0]);
    expect(flow[1].todo).toBe(4);
    expect(flow[2]).toMatchObject({ backlog: 0, todo: 0, done: 0 });
  });

  it("draws the ideal burndown from the total down to zero", () => {
    expect(idealBurndown(10, ["a", "b", "c"]).map((point) => point.ideal)).toEqual([10, 5, 0]);
    expect(idealBurndown(8, ["only"]).map((point) => point.ideal)).toEqual([8]);
  });

  it("shows weeks without activity as zero", () => {
    const filled = fillWeeks([ "2026-12-07", "2026-12-14" ], [{ period: "2026-12-14", created: 3, resolved: 1 }], { created: 0, resolved: 0 });
    expect(filled).toEqual([
      { period: "2026-12-07", created: 0, resolved: 0 },
      { period: "2026-12-14", created: 3, resolved: 1 },
    ]);
  });
});
