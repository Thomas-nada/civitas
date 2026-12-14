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

describe("combine", () => {
  it("is null without a circle that has a total", () => {
    expect(combine(spec, [])).toBeNull();
    expect(combine(spec, [circle(0)])).toBeNull();
  });

  it("averages totals over every circle and the split over those that split", () => {
    const got = combine(spec, [
      circle(100, [0, 60], [1, 40]),
      circle(300, [0, 100], [2, 200]),
      circle(500),
      circle(700, [0, 100], [9, 600]),
    ])!;
    expect(got.voices).toBe(4);
    expect(got.meanTotal).toBe(400);
    expect(got.medianTotal).toBe(400);
    expect(got.splitVoices).toBe(2);
    expect(got.split).toEqual({
      total: 200,
      slices: [
        { option: 2, label: "C", value: 100 },
        { option: 0, label: "A", value: 80 },
        { option: 1, label: "B", value: 20 },
      ],
    });
  });

  it("lets a category of its own with no money in it pass", () => {
    const got = combine(spec, [circle(50, [0, 50], [9, 0])])!;
    expect(got.splitVoices).toBe(1);
    expect(got.medianTotal).toBe(50);
  });

  it("has no split when nobody splits over the survey's options", () => {
    expect(combine(spec, [circle(500)])!.split).toBeNull();
  });
});
