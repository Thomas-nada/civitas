/**
 * Many circles as one: the average total, and the average amount per option.
 * Given weights, every average is a weighted one.
 */

import { PALETTE_SIZE, type Circle, type CircleSpec } from "./circle";
import { largestFirst } from "./donut";

export interface Combined {
  /** Circles with a total: every one counts. */
  readonly voices: number;
  readonly meanTotal: number;
  readonly medianTotal: number;
  /**
   * The average circle: an option nobody funded is a slice of zero, and what
   * the circles did not put in the survey's options is one slice of its own,
   * so the slices add up to the average total.
   */
  readonly split: Circle;
  /** The weight behind the averages: the number of circles when none was given. */
  readonly weight: number;
}

const round2 = (v: number): number => Math.round(v * 100) / 100;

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

/**
 * `otherLabel` names the slice for money outside the survey's options: a
 * category of a circle's own, or a total that was not split.
 */
export function combine(
  spec: CircleSpec,
  circles: readonly Circle[],
  otherLabel: string,
  weights?: readonly number[],
): Combined | null {
  const counted = circles
    .map((circle, i) => ({ circle, weight: weights?.[i] ?? 1 }))
    .filter(({ circle, weight }) => circle.total > 0 && weight > 0)
    .sort((a, b) => a.circle.total - b.circle.total);
  if (counted.length === 0) return null;
  const all = counted.reduce((acc, { weight }) => acc + weight, 0);
  const sums = spec.labels.map(() => 0);
  let outside = 0;
  for (const { circle, weight } of counted) {
    let inside = 0;
    for (const s of circle.slices)
      if (s.option < sums.length) {
        sums[s.option]! += s.value * weight;
        inside += s.value;
      }
    outside += Math.max(0, circle.total - inside) * weight;
  }
  const other = round2(outside / all);
  const slices = [
    ...sums.map((sum, option) => ({
      option,
      label: spec.labels[option]!,
      value: round2(sum / all),
    })),
    ...(other > 0
      ? [
          {
            option: Math.max(sums.length, PALETTE_SIZE),
            label: otherLabel,
            value: other,
          },
        ]
      : []),
  ].sort(largestFirst);
  return {
    voices: counted.length,
    weight: all,
    meanTotal: round2(
      counted.reduce((acc, c) => acc + c.circle.total * c.weight, 0) / all,
    ),
    medianTotal: round2(median(counted, all)),
    split: {
      slices,
      total: round2(slices.reduce((acc, s) => acc + s.value, 0)),
    },
  };
}
