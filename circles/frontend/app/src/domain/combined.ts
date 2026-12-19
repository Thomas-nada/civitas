/**
 * Many circles as one: the average total, and the average amount per option
 * among the circles that split their total over the survey's own options.
 * Given weights, every average is a weighted one.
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
  /** The weight behind the totals: the number of circles when none was given. */
  readonly weight: number;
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

/** The total at which half the weight has accumulated; two that meet there are averaged. */
function median(
  sorted: readonly { circle: Circle; weight: number }[],
  all: number,
): number {
  let passed = 0;
  for (const [i, { circle, weight }] of sorted.entries()) {
    passed += weight;
    if (passed * 2 > all) return circle.total;
    if (passed * 2 === all)
      return (circle.total + (sorted[i + 1]?.circle ?? circle).total) / 2;
  }
  return 0;
}

export function combine(
  spec: CircleSpec,
  circles: readonly Circle[],
  weights?: readonly number[],
): Combined | null {
  const counted = circles
    .map((circle, i) => ({ circle, weight: weights?.[i] ?? 1 }))
    .filter(({ circle, weight }) => circle.total > 0 && weight > 0)
    .sort((a, b) => a.circle.total - b.circle.total);
  if (counted.length === 0) return null;
  const sum = (of: typeof counted): number =>
    of.reduce((acc, { weight }) => acc + weight, 0);
  const all = sum(counted);
  const split = counted.filter(({ circle }) => splits(spec, circle));
  const splitWeight = sum(split);
  const sums = spec.labels.map(() => 0);
  for (const { circle, weight } of split)
    for (const s of circle.slices)
      if (s.option < sums.length) sums[s.option]! += s.value * weight;
  const slices = sums
    .map((sum, option) => ({
      option,
      label: spec.labels[option]!,
      value: round2(sum / splitWeight),
    }))
    .sort(largestFirst);
  return {
    voices: counted.length,
    weight: all,
    meanTotal: round2(
      counted.reduce((acc, c) => acc + c.circle.total * c.weight, 0) / all,
    ),
    medianTotal: round2(median(counted, all)),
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
