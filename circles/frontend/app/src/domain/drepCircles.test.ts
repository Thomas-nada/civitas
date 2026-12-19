import { describe, expect, it } from "vitest";

import { onePerDrep, type DrepCircle } from "./drepCircles";

const drawn = (
  drepId: string,
  total: number,
  postedOn: string | null,
  signed = false,
): DrepCircle => ({ drepId, circle: { total, slices: [] }, signed, postedOn });

describe("onePerDrep", () => {
  it("keeps a DRep's latest circle, and the first listed on a tie", () => {
    const got = onePerDrep([
      drawn("a", 100, "2026-12-14"),
      drawn("a", 200, "2026-12-16"),
      drawn("a", 300, "2026-12-16"),
      drawn("a", 400, null),
      drawn("b", 500, null),
    ]);
    expect(got.map((c) => [c.drepId, c.circle.total])).toEqual([
      ["a", 200],
      ["b", 500],
    ]);
  });

  it("puts the response a DRep signed ahead of any later listing", () => {
    const got = onePerDrep([
      drawn("a", 100, "2026-12-18"),
      drawn("a", 200, null, true),
    ]);
    expect(got.map((c) => c.circle.total)).toEqual([200]);
  });

  it("passes over a circle with no total", () => {
    const got = onePerDrep([
      drawn("a", 0, "2026-12-18"),
      drawn("a", 100, "2026-12-14"),
    ]);
    expect(got.map((c) => c.circle.total)).toEqual([100]);
  });
});
