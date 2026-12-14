/** The misses banked for one key so far, and when the last was (unix seconds). */
export interface Misses {
  readonly misses: number;
  readonly checkedAt: number;
}

/** Misses before a key is no longer asked about on the backoff. */
export const MAX_MISSES = 10;

/**
 * The delay before the first repeat, the refresh cadence; each next one
 * doubles, so the tenth and last attempt comes about a day after the first.
 */
const BACKOFF_BASE_SECONDS = 180;

/** Whether the attempts are used up. */
export const exhausted = ({ misses }: Misses): boolean => misses >= MAX_MISSES;

/** Moderation keeps retrying with the delay capped at about one day. */
export const cappedRetryAt = (m: Misses): number =>
  m.checkedAt +
  BACKOFF_BASE_SECONDS * 2 ** Math.min(m.misses - 1, MAX_MISSES - 1);

/** When a key with these misses is asked again, or null once they are used up. */
export const nextAttemptAt = (m: Misses): number | null =>
  exhausted(m) ? null : cappedRetryAt(m);

/** Whether a key with these misses is asked again at `now` (unix seconds). */
export const due = (m: Misses, now: number): boolean => {
  const at = nextAttemptAt(m);
  return at !== null && now >= at;
};
