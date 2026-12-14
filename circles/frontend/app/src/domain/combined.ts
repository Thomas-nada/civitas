/**
 * Many circles as one: the average total, and the average amount per option
 * among the circles that split their total over the survey's own options.
 */

import type { Circle, CircleSpec } from "./circle";
import { largestFirst } from "./donut";

export interface Combined {
  /** Circles with a total: every one counts toward the average total. */
  readonly voices: number;
  readonly meanTotal: number;
  readonly medianTotal: number;
  /**
   * The average split, drawn as a circle of its own: an option nobody funded
   * is a slice of zero. Null when no circle splits over the survey's options.
   */
  readonly split: Circle | null;
  /** Circles the split averages. */
  readonly splitVoices: number;
}

const round2 = (v: number): number => Math.round(v * 100) / 100;

/**
 * A circle counts toward the split when all it funds are the survey's options;
 * one that funds a category of its own would be averaged as if that money did
 * not exist.
 */
function splits(spec: CircleSpec, circle: Circle): boolean {
  return (
    circle.slices.length > 0 &&
    circle.slices.every((s) => s.value === 0 || s.option < spec.labels.length)
  );
}

export function combine(
  spec: CircleSpec,
  circles: readonly Circle[],
): Combined | null {
  const counted = circles.filter((c) => c.total > 0);
  if (counted.length === 0) return null;
  const totals = counted.map((c) => c.total).sort((a, b) => a - b);
  const mid = totals.length >> 1;
  const split = counted.filter((c) => splits(spec, c));
  const sums = spec.labels.map(() => 0);
  for (const c of split)
    for (const s of c.slices)
      if (s.option < sums.length) sums[s.option]! += s.value;
  const slices = sums
    .map((sum, option) => ({
      option,
      label: spec.labels[option]!,
      value: round2(sum / split.length),
    }))
    .sort(largestFirst);
  return {
    voices: counted.length,
    meanTotal: round2(totals.reduce((a, b) => a + b, 0) / totals.length),
    medianTotal: round2(
      totals.length % 2 ? totals[mid]! : (totals[mid - 1]! + totals[mid]!) / 2,
    ),
    split:
      split.length > 0
        ? {
            slices,
            total: round2(slices.reduce((acc, s) => acc + s.value, 0)),
          }
        : null,
    splitVoices: split.length,
  };
}
