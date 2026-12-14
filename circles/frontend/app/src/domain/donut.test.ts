import { describe, expect, it } from "vitest";

import { SEGMENT_GAP, segmentsOf } from "./donut";

describe("segmentsOf", () => {
  it("lays the positive amounts largest first, a gap after each", () => {
    const segments = segmentsOf([
      { option: 0, value: 1 },
      { option: 1, value: 0 },
      { option: 2, value: 3 },
    ]);
    expect(segments.map((s) => s.of.option)).toEqual([2, 0]);
    expect(segments[0]!.start).toBe(0);
    expect(segments[1]!.start - segments[0]!.end).toBeCloseTo(SEGMENT_GAP);
    expect(segments[1]!.end).toBeCloseTo(Math.PI * 2 - SEGMENT_GAP);
    const [a, b] = segments.map((s) => s.end - s.start);
    expect(a! / b!).toBeCloseTo(3);
  });

  it("closes the ring for a single amount", () => {
    expect(segmentsOf([{ option: 4, value: 9 }])).toEqual([
      { of: { option: 4, value: 9 }, start: 0, end: Math.PI * 2 },
    ]);
  });

  it("keeps apart two amounts for the same option", () => {
    const segments = segmentsOf([
      { option: 1, value: 120, label: "a" },
      { option: 1, value: 90, label: "b" },
    ]);
    expect(segments.map((s) => s.of.label)).toEqual(["a", "b"]);
  });
});
