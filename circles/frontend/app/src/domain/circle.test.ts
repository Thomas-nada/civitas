import { describe, expect, it } from "vitest";
import type { AnswerItem, SurveyDefinition } from "cip-179";
import { initDraft } from "cardano-tessera-respond-core";

import {
  amountLimits,
  circleOfAmounts,
  circleOfAnswers,
  circleOfDrafts,
  circleOfExternal,
  circleSpec,
  circleTracks,
  shareOf,
  trackOf,
} from "./circle";

const def = {
  questions: [
    {
      type: "rating",
      prompt: "Amounts",
      options: { type: "options", labels: ["A", "B", "C"] },
      scale: { type: "numeric", constraints: { min: 0n, max: 400n } },
      requireAll: true,
    },
    {
      type: "numericRange",
      prompt: "Total",
      constraints: { min: 0n, max: 700n, step: 10n },
    },
  ],
} as unknown as SurveyDefinition;

describe("circleSpec", () => {
  it("reads the amounts and total questions", () => {
    expect(circleSpec(def)).toEqual({
      amounts: 0,
      labels: ["A", "B", "C"],
      total: 1,
    });
  });

  it("is null without a numeric-grid rating question", () => {
    expect(
      circleSpec({
        questions: [def.questions[1]],
      } as unknown as SurveyDefinition),
    ).toBeNull();
  });
});

describe("circleOfAnswers", () => {
  const spec = circleSpec(def)!;

  it("sums the amounts and lists them largest first", () => {
    const answers: AnswerItem[] = [
      {
        type: "rating",
        questionIndex: 0,
        ratings: [
          { optionIndex: 2, rating: 50n },
          { optionIndex: 0, rating: 150n },
          { optionIndex: 1, rating: 0n },
        ],
      },
    ];
    expect(circleOfAnswers(spec, answers)).toEqual({
      slices: [
        { option: 0, label: "A", value: 150 },
        { option: 2, label: "C", value: 50 },
        { option: 1, label: "B", value: 0 },
      ],
      total: 200,
    });
  });

  it("falls back to the bare total", () => {
    expect(
      circleOfAnswers(spec, [
        { type: "numeric", questionIndex: 1, value: 300n },
      ]),
    ).toEqual({ slices: [], total: 300 });
  });

  it("is null when neither question is answered", () => {
    expect(circleOfAnswers(spec, [])).toBeNull();
  });
});

describe("circleOfDrafts", () => {
  const spec = circleSpec(def)!;

  it("draws the amounts entered so far", () => {
    const drafts = def.questions.map(initDraft);
    expect(circleOfDrafts(spec, drafts)).toBeNull();
    drafts[0] = {
      skipped: false,
      value: { type: "rating", ratings: [120n, null, 30n] },
    };
    expect(circleOfDrafts(spec, drafts)?.total).toBe(150);
  });
});

describe("shareOf", () => {
  it("is the fraction of the total, and zero of nothing", () => {
    expect(shareOf(85, 340)).toBe(0.25);
    expect(shareOf(1, 0)).toBe(0);
  });
});

describe("circleOfExternal", () => {
  it("gives a matching category its option and numbers the rest past the palette", () => {
    const circle = circleOfExternal(circleSpec(def)!, {
      author: "X",
      postUrl: null,
      total: null,
      slices: [
        { domain: null, label: "Reserve", value: 10 },
        { domain: "b", label: "Mine", value: 30 },
      ],
      drepId: null,
      postedOn: null,
    });
    expect(circle.total).toBe(40);
    expect(circle.slices[0]).toEqual({ option: 1, label: "Mine", value: 30 });
    expect(circle.slices[1]!.option).toBeGreaterThanOrEqual(7);
  });
});

describe("circleTracks", () => {
  const spec = circleSpec(def)!;

  it("gives each track its question", () => {
    expect(circleTracks(def, spec)).toEqual({ categories: 0, total: 1 });
  });

  it("is null when a question must be answered", () => {
    const required = {
      questions: [{ ...def.questions[0]!, required: true }, def.questions[1]!],
    } as unknown as SurveyDefinition;
    expect(circleTracks(required, spec)).toBeNull();
  });

  it("is null when the survey asks anything else", () => {
    const more = {
      questions: [...def.questions, def.questions[1]!],
    } as unknown as SurveyDefinition;
    expect(circleTracks(more, spec)).toBeNull();
  });
});

describe("trackOf", () => {
  const tracks = { categories: 0, total: 1 };
  const drafts = def.questions.map(initDraft);

  it("is undecided until one question is skipped", () => {
    expect(trackOf(tracks, drafts)).toBeNull();
    expect(
      trackOf(
        tracks,
        drafts.map((d) => ({ ...d, skipped: true })),
      ),
    ).toBeNull();
  });

  it("is the track whose question is not skipped", () => {
    expect(
      trackOf(tracks, [drafts[0]!, { ...drafts[1]!, skipped: true }]),
    ).toBe("categories");
    expect(
      trackOf(tracks, [{ ...drafts[0]!, skipped: true }, drafts[1]!]),
    ).toBe("total");
  });
});

describe("circleOfAmounts", () => {
  const spec = circleSpec(def)!;

  it("reads a link's amounts in option order", () => {
    const circle = circleOfAmounts(spec, [10, 0, 30], false)!;
    expect(circle.total).toBe(40);
    expect(circle.slices.map((s) => [s.label, s.value])).toEqual([
      ["C", 30],
      ["A", 10],
      ["B", 0],
    ]);
  });

  it("reads a bare total", () => {
    expect(circleOfAmounts(spec, [300], true)).toEqual({
      slices: [],
      total: 300,
    });
  });
});

describe("amountLimits", () => {
  const spec = circleSpec(def)!;
  const drafts = (ratings: (bigint | null)[]) => [
    { skipped: false, value: { type: "rating" as const, ratings } },
    initDraft(def.questions[1]!),
  ];

  it("gives the span and nothing outside it for amounts that fit", () => {
    expect(amountLimits(def, spec, drafts([0n, 400n, null]))).toEqual({
      min: 0,
      max: 400,
      outside: [],
    });
  });

  it("names the options drafted outside the span", () => {
    expect(
      amountLimits(def, spec, drafts([2341n, 21n, 401n]))!.outside,
    ).toEqual(["A", "C"]);
  });
});
