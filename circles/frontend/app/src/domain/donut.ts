/**
 * The geometry of a circle drawn as a ring: segments clockwise from twelve
 * o'clock, largest first, parted by a fixed gap. Imports nothing, so the
 * share image drawn outside the app bundle places segments identically.
 */

/** The angle left empty after each segment, in radians. */
export const SEGMENT_GAP = 0.075;

/** Ring thickness as a fraction of the radius of its centre line. */
export const RING_WEIGHT = 22 / 70;

export interface Amount {
  /** The option's index, which fixes its colour wherever it is drawn. */
  readonly option: number;
  readonly value: number;
}

/** Largest first; equal amounts keep option order. */
export const largestFirst = (a: Amount, b: Amount): number =>
  b.value - a.value || a.option - b.option;

export interface Segment<A extends Amount = Amount> {
  /** The amount this segment draws. */
  readonly of: A;
  /** Radians clockwise from twelve o'clock. */
  readonly start: number;
  readonly end: number;
}

/** The positive amounts as segments; a single one closes the ring. */
export function segmentsOf<A extends Amount>(
  amounts: readonly A[],
): Segment<A>[] {
  const drawn = amounts.filter((a) => a.value > 0).sort(largestFirst);
  const total = drawn.reduce((acc, a) => acc + a.value, 0);
  if (drawn.length === 1)
    return [{ of: drawn[0]!, start: 0, end: Math.PI * 2 }];
  const span = Math.PI * 2 - drawn.length * SEGMENT_GAP;
  let angle = 0;
  return drawn.map((a) => {
    const start = angle;
    const end = start + (a.value / total) * span;
    angle = end + SEGMENT_GAP;
    return { of: a, start, end };
  });
}

/** A segment's centre line as an SVG path, on a ring of radius `r`. */
export function arcPath(cx: number, cy: number, r: number, s: Segment): string {
  const at = (angle: number): string =>
    `${(cx + r * Math.sin(angle)).toFixed(2)} ${(cy - r * Math.cos(angle)).toFixed(2)}`;
  const large = s.end - s.start > Math.PI ? 1 : 0;
  return `M ${at(s.start)} A ${r} ${r} 0 ${large} 1 ${at(s.end)}`;
}
