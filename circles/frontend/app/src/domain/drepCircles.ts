/**
 * The circles DReps drew, one per DRep, for an average weighted by voting
 * power: a DRep listed in several places would otherwise weigh several times.
 */

import type { Circle } from "./circle";

export interface DrepCircle {
  /** The DRep's CIP-129 `drep1…` id. */
  readonly drepId: string;
  readonly circle: Circle;
  /** A response to the survey, signed with the DRep's own key. */
  readonly signed: boolean;
  /** The day it was posted, `YYYY-MM-DD`; null when unknown. */
  readonly postedOn: string | null;
}

/** Whether `a` speaks for the DRep ahead of `b`: their own signature first, then the later day. */
const ahead = (a: DrepCircle, b: DrepCircle): boolean =>
  a.signed !== b.signed ? a.signed : (a.postedOn ?? "") > (b.postedOn ?? "");

/**
 * One circle per DRep among those with a total: the one they signed, else
 * the latest posted; the first listed wins a tie.
 */
export function onePerDrep(circles: readonly DrepCircle[]): DrepCircle[] {
  const chosen = new Map<string, DrepCircle>();
  for (const c of circles) {
    if (c.circle.total <= 0) continue;
    const held = chosen.get(c.drepId);
    if (!held || ahead(c, held)) chosen.set(c.drepId, c);
  }
  return [...chosen.values()];
}
