/**
 * A response read as an allocation: one amount per option of a numeric-grid
 * rating question, drawn as a ring whose whole is the sum. A response that
 * answers a numeric-range question instead is a bare total with no slices.
 */

import type { AnswerItem, Question, SurveyDefinition } from "cip-179";
import { optionLabelOf } from "cip-179/domain";
import type { Draft } from "cardano-tessera-respond-core";

import { largestFirst, type Amount } from "./donut";
import type { ExternalCircle } from "./externalCircles";

export interface CircleSpec {
  /** Index of the rating question whose ratings are the slices. */
  readonly amounts: number;
  readonly labels: readonly string[];
  /** Index of the numeric-range question giving a bare total, if any. */
  readonly total: number | null;
}

export interface Slice extends Amount {
  readonly label: string;
}

export interface Circle {
  /** Largest first, an amount of zero included. Empty for a bare total. */
  readonly slices: readonly Slice[];
  readonly total: number;
}

function optionCount(q: Question & { type: "rating" }): number {
  return q.options.type === "options"
    ? q.options.labels.length
    : q.options.count;
}

/** The questions a survey's circles are read from; null when it has none. */
export function circleSpec(def: SurveyDefinition): CircleSpec | null {
  const amounts = def.questions.findIndex(
    (q) =>
      q.type === "rating" &&
      q.scale.type === "numeric" &&
      q.scale.constraints.min >= 0n,
  );
  if (amounts < 0) return null;
  const q = def.questions[amounts] as Question & { type: "rating" };
  const total = def.questions.findIndex((x) => x.type === "numericRange");
  return {
    amounts,
    labels: Array.from({ length: optionCount(q) }, (_, i) =>
      optionLabelOf(q, i),
    ),
    total: total < 0 ? null : total,
  };
}

function build(
  spec: CircleSpec,
  amounts: readonly (readonly [number, bigint])[] | null,
  total: bigint | null,
): Circle | null {
  if (amounts) {
    const slices = amounts
      .map(([option, value]) => ({
        option,
        label: spec.labels[option] ?? optionLabelOf(undefined, option),
        value: Number(value),
      }))
      .sort(largestFirst);
    const sum = slices.reduce((acc, s) => acc + s.value, 0);
    if (sum > 0) return { slices, total: sum };
  }
  return total !== null && total > 0n
    ? { slices: [], total: Number(total) }
    : null;
}

/** The circle a submitted response draws; null when it answers neither question. */
export function circleOfAnswers(
  spec: CircleSpec,
  answers: readonly AnswerItem[],
): Circle | null {
  let amounts: (readonly [number, bigint])[] | null = null;
  let total: bigint | null = null;
  for (const a of answers) {
    if (a.type === "rating" && a.questionIndex === spec.amounts)
      amounts = a.ratings.map((r) => [r.optionIndex, r.rating] as const);
    else if (a.type === "numeric" && a.questionIndex === spec.total)
      total = a.value;
  }
  return build(spec, amounts, total);
}

/** The circle the answers being drafted would draw. */
/** The span one amount may take, and the options drafted outside it. */
export interface AmountLimits {
  readonly min: number;
  readonly max: number;
  /** Labels of the options whose drafted amount the survey will not accept. */
  readonly outside: readonly string[];
}

export function amountLimits(
  def: SurveyDefinition,
  spec: CircleSpec,
  drafts: readonly Draft[],
): AmountLimits | null {
  const q = def.questions[spec.amounts];
  if (q?.type !== "rating" || q.scale.type !== "numeric") return null;
  const { min, max, step } = q.scale.constraints;
  const a = drafts[spec.amounts];
  const ratings =
    a && !a.skipped && a.value.type === "rating" ? a.value.ratings : [];
  const fits = (r: bigint): boolean =>
    r >= min &&
    r <= max &&
    (step === undefined || step <= 0n || (r - min) % step === 0n);
  return {
    min: Number(min),
    max: Number(max),
    outside: ratings.flatMap((r, i) =>
      r === null || fits(r) ? [] : [spec.labels[i] ?? String(i + 1)],
    ),
  };
}

export function circleOfDrafts(
  spec: CircleSpec,
  drafts: readonly Draft[],
): Circle | null {
  const a = drafts[spec.amounts];
  const t = spec.total === null ? undefined : drafts[spec.total];
  const amounts =
    a && !a.skipped && a.value.type === "rating"
      ? a.value.ratings.flatMap((r, i) => (r === null ? [] : [[i, r] as const]))
      : null;
  const total =
    t && !t.skipped && t.value.type === "numeric" ? t.value.value : null;
  return build(spec, amounts, total);
}

/**
 * A circle another site collected, on this survey's options: a category whose
 * canonical name is an option's label takes that option, and so its colour;
 * any other is numbered past the palette.
 */
export function circleOfExternal(
  spec: CircleSpec,
  from: ExternalCircle,
): Circle {
  const byLabel = new Map(spec.labels.map((l, i) => [l.toLowerCase(), i]));
  const slices = from.slices
    .map((s, i) => ({
      option:
        byLabel.get(s.domain?.toLowerCase() ?? "") ??
        spec.labels.length + PALETTE_SIZE + i,
      label: s.label,
      value: s.value,
    }))
    .sort(largestFirst);
  return {
    slices,
    total: from.total ?? slices.reduce((acc, s) => acc + s.value, 0),
  };
}

/**
 * The circle a share link's amounts draw: one per option in option order, or
 * a single bare total.
 */
export function circleOfAmounts(
  spec: CircleSpec,
  amounts: readonly number[],
  bare: boolean,
): Circle | null {
  return bare
    ? build(spec, null, BigInt(amounts[0] ?? 0))
    : build(
        spec,
        amounts.map((value, option) => [option, BigInt(value)] as const),
        null,
      );
}

/** The two ways to answer a survey that asks for a split or a bare total. */
export type Track = "categories" | "total";

/**
 * The question each track answers, when the survey is exactly that choice:
 * an amounts question and a total question, either of which may be left out.
 */
export function circleTracks(
  def: SurveyDefinition,
  spec: CircleSpec,
): Record<Track, number> | null {
  if (spec.total === null || def.questions.length !== 2) return null;
  if (def.questions.some((q) => q.required)) return null;
  return { categories: spec.amounts, total: spec.total };
}

/**
 * The track the drafts are on: the one whose question is being answered while
 * the other is skipped. Picking a track is skipping the other's question, so
 * a restored or prefilled form is on its track without anything else kept.
 */
/** Whether the survey's questions are two ways to answer, not two questions. */
export function hasTracks(def: SurveyDefinition): boolean {
  const spec = circleSpec(def);
  return spec !== null && circleTracks(def, spec) !== null;
}

export function trackOf(
  tracks: Record<Track, number>,
  drafts: readonly Draft[],
): Track | null {
  const open = (t: Track): boolean => drafts[tracks[t]]?.skipped === false;
  if (open("categories") === open("total")) return null;
  return open("categories") ? "categories" : "total";
}

/** A slice's fraction of its circle's total. */
export function shareOf(value: number, total: number): number {
  return total > 0 ? value / total : 0;
}

/** How many options get a colour of their own; the rest share a neutral one. */
export const PALETTE_SIZE = 7;
