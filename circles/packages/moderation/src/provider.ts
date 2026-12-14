/**
 * Harm categories, after the EU DSA transparency database's statement of
 * reasons and common trust & safety taxonomies.
 */
export const CATEGORIES = [
  "personal-data",
  "scam",
  "violence",
  "hate",
  "harassment",
  "sexual",
  "minors",
  "self-harm",
  "terrorism",
  "spam",
] as const;
export type Category = (typeof CATEGORIES)[number];

/** What a classifier says about one text. */
export interface Verdict {
  /** In [0, 1], for each category the provider covers. */
  readonly scores: Partial<Record<Category, number>>;
  /** The provider's response, without headers, for later inspection. */
  readonly raw: unknown;
  /** US dollars, when the provider bills per call. */
  readonly cost?: number;
}

/**
 * A classifier, mapped onto this taxonomy. A category in `covers` gets a
 * score for every text; one outside it is reported as not covered, never as
 * scored 0.
 */
export interface Provider {
  /** The provider and its policy version: a policy change is a new name. */
  readonly name: string;
  /** The pinned model or version. */
  readonly model: string;
  readonly covers: readonly Category[];
  classify(text: string, signal?: AbortSignal): Promise<Verdict>;
}

/** The highest score of a verdict, 0 when it has none. */
export const topScore = (verdict: Pick<Verdict, "scores">): number =>
  Math.max(0, ...Object.values(verdict.scores));
