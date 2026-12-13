import { planRank, RANK_GAP, type Ranked } from "./work-rank";

const list = (...ranks: number[]): Ranked[] => ranks.map((rank, index) => ({ id: `t${index + 1}`, rank }));

function apply(order: Ranked[], plan: ReturnType<typeof planRank>): string[] {
  const next = order.map((item) => ({ ...item, rank: plan.changes.find((change) => change.id === item.id)?.rank ?? item.rank }));
  return next.sort((a, b) => a.rank - b.rank || order.findIndex((x) => x.id === a.id) - order.findIndex((x) => x.id === b.id)).map((item) => item.id);
}

describe("planRank", () => {
  it("places a ticket between two others by changing only its own rank", () => {
    const order = list(1024, 2048, 3072);
    const plan = planRank(order, "t3", { beforeId: "t2" });
    expect(plan.renumbered).toBe(false);
    expect(plan.changes).toEqual([{ id: "t3", rank: 1536 }]);
    expect(apply(order, plan)).toEqual(["t1", "t3", "t2"]);
  });

  it("moves to the end when no anchor is given", () => {
    const order = list(1024, 2048, 3072);
    const plan = planRank(order, "t1");
    expect(plan.changes).toEqual([{ id: "t1", rank: 3072 + RANK_GAP }]);
  });

  it("moves to the top by going below the first rank", () => {
    const order = list(5000, 6000, 7000);
    const plan = planRank(order, "t3", { beforeId: "t1" });
    expect(plan.changes).toEqual([{ id: "t3", rank: 5000 - RANK_GAP }]);
    expect(apply(order, plan)).toEqual(["t3", "t1", "t2"]);
  });

  it("places after an anchor", () => {
    const order = list(1024, 2048, 3072);
    const plan = planRank(order, "t1", { afterId: "t2" });
    expect(apply(order, plan)).toEqual(["t2", "t1", "t3"]);
  });

  it("renumbers the project when tickets share a rank", () => {
    const order = list(0, 0, 0, 0);
    const plan = planRank(order, "t4", { beforeId: "t2" });
    expect(plan.renumbered).toBe(true);
    expect(apply(order, plan)).toEqual(["t1", "t4", "t2", "t3"]);
    expect(new Set(plan.changes.map((change) => change.rank)).size).toBe(plan.changes.length);
  });

  it("renumbers when there is no room between neighbours", () => {
    const order = list(10, 11, 12);
    const plan = planRank(order, "t3", { beforeId: "t2" });
    expect(plan.renumbered).toBe(true);
    expect(apply(order, plan)).toEqual(["t1", "t3", "t2"]);
  });

  it("renumbers when going above a first ticket with a tiny rank", () => {
    const order = list(500, 2000);
    const plan = planRank(order, "t2", { beforeId: "t1" });
    expect(plan.renumbered).toBe(true);
    expect(apply(order, plan)).toEqual(["t2", "t1"]);
  });

  it("writes nothing when the ticket is already in place", () => {
    const order = list(1024, 2048, 3072);
    const plan = planRank(order, "t2", { afterId: "t1" });
    expect(plan.changes).toEqual([]);
  });

  it("refuses an anchor outside the project", () => {
    expect(() => planRank(list(1, 2), "t1", { beforeId: "other" })).toThrow();
  });
});
