import { describe, expect, it } from "vitest";

import type { Circle, CircleSpec } from "./circle";
import { combine } from "./combined";

const spec: CircleSpec = { amounts: 0, labels: ["A", "B", "C"], total: 1 };
const circle = (total: number, ...amounts: [number, number][]): Circle => ({
  total,
  slices: amounts.map(([option, value]) => ({
    option,
    label: spec.labels[option] ?? "own",
    value,
  })),
});
const OTHER = { option: 7, label: "Other" };

describe("combine", () => {
  it("is null without a circle that has a total", () => {
    expect(combine(spec, [], "Other")).toBeNull();
    expect(combine(spec, [circle(0)], "Other")).toBeNull();
  });

  it("averages every circle, and draws what is outside the options as one slice", () => {
    const got = combine(
      spec,
      [
        circle(100, [0, 60], [1, 40]),
        circle(300, [0, 100], [2, 200]),
        circle(500),
        circle(700, [0, 100], [9, 600]),
      ],
      "Other",
    )!;
    expect(got.voices).toBe(4);
    expect(got.meanTotal).toBe(400);
    expect(got.medianTotal).toBe(400);
    expect(got.split).toEqual({
      total: 400,
      slices: [
        { ...OTHER, value: 275 },
        { option: 0, label: "A", value: 65 },
        { option: 2, label: "C", value: 50 },
        { option: 1, label: "B", value: 10 },
      ],
    });
  });

  it("weights every average, and leaves out a circle with no weight", () => {
    const got = combine(
      spec,
      [
        circle(100, [0, 100]),
        circle(300, [0, 100], [1, 200]),
        circle(900, [0, 900]),
        circle(500),
      ],
      "Other",
      [3, 1, 0, 1],
    )!;
    expect(got.voices).toBe(3);
    expect(got.weight).toBe(5);
    expect(got.meanTotal).toBe(220);
    expect(got.medianTotal).toBe(100);
    expect(got.split).toEqual({
      total: 220,
      slices: [
        { ...OTHER, value: 100 },
        { option: 0, label: "A", value: 80 },
        { option: 1, label: "B", value: 40 },
        { option: 2, label: "C", value: 0 },
      ],
    });
  });

  it("averages the two totals that meet at half the weight", () => {
    expect(
      combine(
        spec,
        [circle(100), circle(200), circle(400)],
        "Other",
        [2, 1, 1],
      )!.medianTotal,
    ).toBe(150);
  });

  it("has no slice for the rest when every circle splits over the options", () => {
    const got = combine(spec, [circle(50, [0, 50], [9, 0])], "Other")!;
    expect(got.split.slices.map((s) => s.option)).toEqual([0, 1, 2]);
    expect(got.split.total).toBe(50);
  });
});
