import { afterEach, describe, expect, it, vi } from "vitest";

import { Role, type Credential, type SurveyDefinition } from "cip-179";
import {
  hexToBytes,
  refKey,
  type ChainTip,
  type ResponseRecord,
  type SurveyRecord,
} from "cip-179/domain";

import { toJsonSafe } from "cip-179/tally";
import { JEV_HIDE_THRESHOLD, type Provider } from "cardano-tessera-moderation";

import { materializeSnapshot } from "./materialize";
import { loadConfig } from "./config";
import { createApp } from "./http";
import {
  hideThreshold,
  moderate,
  moderationRun,
  responseText,
  surveyText,
} from "./moderate";
import {
  OPERATIONAL_RETENTION_SECONDS,
  type BackendStore,
  type Classifier,
  type ModerationVerdictRow,
} from "./store";
import { ALL_SLOTS, testStore, type TestStore } from "./testing/store";

const JEV: Classifier = { provider: "jev-v3", model: "jev-1.14.0" };
const NOW = 1_800_000_000;

const tip: ChainTip = {
  epoch: 500,
  slot: 1_000_000,
  time: 1_750_000_000,
  epochSlot: 5_000,
  govActionLifetime: 6,
};
const owner: Credential = { type: "key", keyHash: hexToBytes("11") };

const survey = (tx: string, slot: number, title: string): SurveyRecord => ({
  txHash: tx,
  slot,
  epochNo: 499,
  ref: { txId: hexToBytes(tx), index: 0 },
  definition: {
    specVersion: 5,
    owner,
    title,
    description: "",
    eligibleRoles: [Role.Stakeholder],
    endEpoch: 510,
    submissionMode: { type: "public" },
    questions: [
      {
        type: "custom",
        prompt: "Why?",
        methodSchema: {
          uri: "https://example.com/m",
          hash: new Uint8Array(32),
        },
      },
    ],
  } as unknown as SurveyDefinition,
});

const response = (
  target: SurveyRecord,
  tx: string,
  slot: number,
  answers: ResponseRecord["response"]["answers"],
): ResponseRecord => ({
  txHash: tx,
  slot,
  epochNo: 500,
  responseIndex: 0,
  response: {
    specVersion: 5,
    surveyRef: target.ref,
    role: Role.Stakeholder,
    credential: owner,
    answers,
  },
});

const S1 = survey("a1".repeat(32), 900_000, "first");
const S2 = survey("a2".repeat(32), 800_000, "second");
const PUBLIC = response(S1, "b1".repeat(32), 950_000, {
  type: "public",
  answers: [{ type: "custom", questionIndex: 0, value: "because" }],
});
const SEALED = response(S1, "b2".repeat(32), 940_000, {
  type: "sealed",
  ciphertext: new Uint8Array(4),
});

async function seeded(
  surveys: SurveyRecord[] = [S1, S2],
  responses: ResponseRecord[] = [PUBLIC, SEALED],
): Promise<TestStore> {
  const store = testStore();
  const snapshot = materializeSnapshot(
    { surveys, responses, cancellations: [] },
    tip,
    [],
    new Map(),
  );
  await store.reconcileSegment(
    ALL_SLOTS,
    snapshot.surveys,
    snapshot.responses,
    snapshot.cancellations,
    [],
    1,
  );
  return store;
}

const verdict = (
  kind: ModerationVerdictRow["kind"],
  key: string,
  over: Partial<ModerationVerdictRow> = {},
): ModerationVerdictRow => ({
  id: `v-${kind}-${key.slice(0, 4)}`,
  kind,
  key,
  ...JEV,
  scores: "{}",
  top: 0,
  threshold: 0.66,
  cost: null,
  at: NOW,
  ...over,
});

const keysOf = (rows: readonly { key: string }[]) => rows.map((r) => r.key);
const responseKey = (r: ResponseRecord) => `${r.txHash}:${r.responseIndex}`;

describe("moderation store", () => {
  it("offers unclassified surveys oldest first, per classifier", async () => {
    const store = await seeded();
    expect(keysOf(await store.surveysToClassify(JEV, NOW, 10))).toEqual([
      refKey(S2.ref),
      refKey(S1.ref),
    ]);
    await store.putVerdict(verdict("survey", refKey(S2.ref)), false);
    expect(keysOf(await store.surveysToClassify(JEV, NOW, 10))).toEqual([
      refKey(S1.ref),
    ]);
    const other = { ...JEV, provider: "jev-v4" };
    expect(await store.surveysToClassify(other, NOW, 10)).toHaveLength(2);
    expect(await store.surveysToClassify(JEV, NOW, 0)).toEqual([]);
  });

  it("holds a missed item back until its retry", async () => {
    const store = await seeded();
    await store.putModerationMiss({
      kind: "survey",
      key: refKey(S1.ref),
      misses: 3,
      checkedAt: NOW,
      retryAt: NOW + 60,
      error: "anchor: unreachable",
    });
    expect(keysOf(await store.surveysToClassify(JEV, NOW, 10))).toEqual([
      refKey(S2.ref),
    ]);
    const due = await store.surveysToClassify(JEV, NOW + 60, 10);
    expect(due.find((s) => s.key === refKey(S1.ref))?.misses).toBe(3);
  });

  it("offers public responses immediately and sealed ones once revealed", async () => {
    const store = await seeded();
    expect(keysOf(await store.responsesToClassify(JEV, NOW, 10))).toEqual([
      responseKey(PUBLIC),
    ]);
    await store.putSurveyContent(refKey(S1.ref), '{"doc":1}');
    await store.putVerdict(verdict("survey", refKey(S1.ref)), false);
    const [only, ...rest] = await store.responsesToClassify(JEV, NOW, 10);
    expect(rest).toEqual([]);
    expect(only).toMatchObject({
      key: responseKey(PUBLIC),
      revealed: null,
      document: '{"doc":1}',
      misses: 0,
    });
    expect(JSON.parse(only!.survey).txHash).toBe(S1.txHash);

    await store.putSealedReveals([
      { txHash: SEALED.txHash, responseIndex: 0, response: '{"answers":1}' },
    ]);
    const after = await store.responsesToClassify(JEV, NOW, 10);
    expect(keysOf(after)).toEqual([responseKey(SEALED), responseKey(PUBLIC)]);
    expect(after[0]!.revealed).toBe('{"answers":1}');
  });

  it("hides on a verdict unless an operator decided or it is hidden already", async () => {
    const store = await seeded();
    const [a, b] = [refKey(S1.ref), refKey(S2.ref)];
    await store.appendHideDecision({
      kind: "survey",
      key: b,
      action: "unhide",
      caseId: "case-7",
      at: 1,
      decidedBy: "operator",
    });
    expect(await store.putVerdict(verdict("survey", a), true)).toBe(true);
    expect(await store.putVerdict(verdict("survey", b), true)).toBe(false);
    const again = verdict("survey", a, { id: "v2", provider: "jev-v4" });
    expect(await store.putVerdict(again, true)).toBe(false);
    expect(
      (await store.hideLog()).map(({ key, action, caseId, decidedBy }) => ({
        key,
        action,
        caseId,
        decidedBy,
      })),
    ).toEqual([
      { key: b, action: "unhide", caseId: "case-7", decidedBy: "operator" },
      {
        key: a,
        action: "hide",
        caseId: verdict("survey", a).id,
        decidedBy: "classifier",
      },
    ]);
    expect((await store.hideState()).hidden.survey).toEqual([a]);
  });

  it("drops an item's miss with its verdict", async () => {
    const store = await seeded();
    const key = responseKey(PUBLIC);
    await store.putModerationMiss({
      kind: "response",
      key,
      misses: 1,
      checkedAt: NOW,
      retryAt: NOW + 180,
      error: "provider: 503",
    });
    await store.putVerdict(verdict("response", key), false);
    expect(
      store.db.prepare("SELECT COUNT(*) AS n FROM moderation_miss").get(),
    ).toEqual({ n: 0 });
  });
});

describe("rendering", () => {
  const wire = (value: unknown) => JSON.stringify(toJsonSafe(value));
  const external = survey("a3".repeat(32), 1, "");
  const withAnchor: SurveyRecord = {
    ...external,
    definition: {
      ...external.definition,
      questions: external.definition.questions.map((q) => ({
        ...q,
        prompt: "",
      })),
      contentAnchor: { uri: "ipfs://doc", hash: new Uint8Array(32) },
    },
  };
  const document = JSON.stringify({
    kind: "cardano-survey-presentation",
    title: "Anchored title",
    questions: [{ prompt: "Anchored prompt" }],
  });

  it("renders a survey under its banked document", () => {
    const text = surveyText({ key: "k", record: wire(withAnchor), document });
    expect(text).toContain("Title: Anchored title");
    expect(
      surveyText({ key: "k", record: wire(withAnchor), document: null }),
    ).not.toContain("Anchored");
  });

  it("renders a response's answers with its survey's prompts", () => {
    const answered = response(withAnchor, "c1".repeat(32), 2, {
      type: "public",
      answers: [{ type: "custom", questionIndex: 0, value: "fine" }],
    });
    const row = {
      key: "k",
      record: wire(answered),
      revealed: null,
      survey: wire(withAnchor),
      document,
    };
    expect(responseText(row)).toBe('Answer to "Anchored prompt": fine');
  });

  it("renders a sealed response by its revealed answers, nothing before", () => {
    const row = {
      key: "k",
      record: wire(SEALED),
      survey: wire(S1),
      document: null,
    };
    expect(responseText({ ...row, revealed: null })).toBe("");
    const revealed = wire({
      ...SEALED.response,
      answers: {
        type: "public",
        answers: [{ type: "custom", questionIndex: 0, value: "later" }],
      },
    });
    expect(responseText({ ...row, revealed })).toBe('Answer to "Why?": later');
  });
});

describe("moderate", () => {
  afterEach(() => vi.useRealTimers());

  /** Scores by the text's first line; records every text it was given. */
  const fake = (score: (text: string) => number | Error) => {
    const texts: string[] = [];
    const provider: Provider = {
      name: JEV.provider,
      model: JEV.model,
      covers: ["hate"],
      async classify(text, signal) {
        expect(signal).toBeInstanceOf(AbortSignal);
        texts.push(text);
        const s = score(text);
        if (s instanceof Error) throw s;
        return { scores: { hate: s }, raw: null, cost: 0.0001 };
      },
    };
    return { provider, texts };
  };
  const run = (provider: Provider, over: { nowSec?: number } = {}) => ({
    provider,
    threshold: 0.66,
    nowSec: NOW,
    deadlineMs: Date.now() + 60_000,
    fetchDocument: async () => {
      throw new Error("no document in this test");
    },
    ...over,
  });
  const verdicts = (store: TestStore) =>
    store.db
      .prepare(
        "SELECT id, kind, key, scores, top FROM moderation_verdict ORDER BY rowid",
      )
      .all() as {
      id: string;
      kind: string;
      key: string;
      scores: string | null;
      top: number;
    }[];

  it("classifies surveys, then their responses, and hides what reaches the threshold", async () => {
    const store = await seeded();
    const { provider, texts } = fake((t) =>
      t.startsWith("Title: first") ? 0.66 : 0.2,
    );
    expect(await moderate(store, run(provider))).toEqual({
      classified: 3,
      hidden: 1,
      failed: 0,
      cost: expect.closeTo(0.0003),
      stopped: null,
    });
    expect(texts).toEqual([
      expect.stringMatching(/^Title: second/),
      expect.stringMatching(/^Title: first/),
      'Answer to "Why?": because',
    ]);
    const rows = verdicts(store);
    expect(rows.map((v) => [v.kind, v.key])).toEqual([
      ["survey", refKey(S2.ref)],
      ["survey", refKey(S1.ref)],
      ["response", responseKey(PUBLIC)],
    ]);
    const [hide] = await store.hideLog();
    expect(hide).toMatchObject({
      kind: "survey",
      key: refKey(S1.ref),
      action: "hide",
      caseId: rows[1]!.id,
      decidedBy: "classifier",
    });
    expect(await moderate(store, run(provider))).toMatchObject({
      classified: 0,
    });
  });

  it("never hides a key an operator decided on", async () => {
    const store = await seeded();
    await store.appendHideDecision({
      kind: "survey",
      key: refKey(S1.ref),
      action: "unhide",
      caseId: "case-3",
      at: 1,
      decidedBy: "operator",
    });
    const { provider } = fake(() => 0.99);
    expect(await moderate(store, run(provider))).toMatchObject({ hidden: 2 });
    expect((await store.hideState()).hidden).toMatchObject({
      survey: [refKey(S2.ref)],
      response: [responseKey(PUBLIC)],
    });
  });

  it("ends the run at a classifier failure and retries that item on the backoff", async () => {
    const store = await seeded();
    const { provider, texts } = fake((t) =>
      t.startsWith("Title: second") ? new Error("503 busy") : 0.1,
    );
    expect(await moderate(store, run(provider))).toMatchObject({
      classified: 0,
      failed: 1,
      stopped: "classifier failed",
    });
    expect(
      store.db
        .prepare(
          "SELECT kind, misses, retry_at AS retryAt, error FROM moderation_miss",
        )
        .all(),
    ).toEqual([
      {
        kind: "survey",
        misses: 1,
        retryAt: NOW + 180,
        error: "classifier: 503 busy",
      },
    ]);
    texts.length = 0;
    expect(await moderate(store, run(provider))).toMatchObject({
      classified: 2,
      stopped: null,
    });
    expect(texts.some((t) => t.startsWith("Title: second"))).toBe(false);
    await moderate(store, run(provider, { nowSec: NOW + 180 }));
    expect(texts.filter((t) => t.startsWith("Title: second"))).toHaveLength(1);
  });

  it("stops starting items at the deadline, keeping every verdict written", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const store = await seeded();
    const { provider } = fake(() => {
      vi.setSystemTime(Date.now() + 61_000);
      return 0.1;
    });
    expect(await moderate(store, run(provider))).toMatchObject({
      classified: 1,
      stopped: "deadline",
    });
    expect(verdicts(store)).toHaveLength(1);
    expect(
      await moderate(store, {
        ...run(provider),
        deadlineMs: Date.now() + 60_000,
      }),
    ).toMatchObject({
      classified: 1,
      stopped: "deadline",
    });
    expect(verdicts(store)).toHaveLength(2);
  });

  it("stores a verdict without a call for an item with no free text", async () => {
    const choice = response(S2, "d1".repeat(32), 960_000, {
      type: "public",
      answers: [{ type: "singleChoice", questionIndex: 0, optionIndex: 0 }],
    } as unknown as ResponseRecord["response"]["answers"]);
    const store = await seeded([S2], [choice]);
    const { provider, texts } = fake(() => 0.1);
    await moderate(store, run(provider));
    expect(texts).toHaveLength(1);
    expect(verdicts(store).at(-1)).toMatchObject({
      key: responseKey(choice),
      scores: null,
      top: 0,
    });
  });

  it("classifies fallback text and rescores only changed text when the document arrives", async () => {
    const anchored: SurveyRecord = {
      ...S1,
      definition: {
        ...S1.definition,
        title: "",
        contentAnchor: { uri: "ipfs://doc", hash: new Uint8Array(32) },
      },
    };
    const store = await seeded([anchored], [PUBLIC]);
    const { provider, texts } = fake(() => 0.1);
    const missing = await moderate(store, run(provider));
    expect(missing).toMatchObject({ classified: 2, failed: 1 });
    texts.length = 0;
    const document = { kind: "cardano-survey-presentation", title: "Fetched" };
    const fetched = await moderate(store, {
      ...run(provider, { nowSec: NOW + 180 }),
      fetchDocument: async () => document,
    });
    expect(fetched).toMatchObject({ classified: 1, failed: 0 });
    expect(texts[0]).toMatch(/^Title: Fetched/);
    expect(
      store.db.prepare("SELECT document FROM survey_content").all(),
    ).toEqual([{ document: JSON.stringify(document) }]);
  });
});

describe("hideThreshold", () => {
  it("is the evaluated one unless overridden", () => {
    expect(hideThreshold(loadConfig({}))).toBe(JEV_HIDE_THRESHOLD);
    expect(hideThreshold(loadConfig({ JEV_HIDE_THRESHOLD: "" }))).toBe(
      JEV_HIDE_THRESHOLD,
    );
    expect(hideThreshold(loadConfig({ JEV_HIDE_THRESHOLD: "0.25" }))).toBe(
      0.25,
    );
  });

  it.each(["abc", "0", "-0.5", "1.5"])("refuses %s", (value) => {
    const config = loadConfig({ JEV_HIDE_THRESHOLD: value });
    expect(() => hideThreshold(config)).toThrow("JEV_HIDE_THRESHOLD");
  });
});

describe("moderationRun", () => {
  const untouchable = new Proxy({} as BackendStore, {
    get: (_, name) => {
      throw new Error(`store.${String(name)} read`);
    },
  });

  it("touches nothing without the key", async () => {
    expect(await moderationRun(loadConfig({}), untouchable)).toBeNull();
  });

  it("touches nothing with a bad threshold", async () => {
    const config = loadConfig({
      TYPESAFE_API_KEY: "test-key",
      JEV_HIDE_THRESHOLD: "0,5",
    });
    await expect(moderationRun(config, untouchable)).rejects.toThrow(
      "JEV_HIDE_THRESHOLD",
    );
  });

  it("skips while another run holds the moderation lease", async () => {
    const store = await seeded();
    const now = Math.floor(Date.now() / 1000);
    expect(await store.acquireLease("refresh", now, 600)).not.toBeNull();
    expect(await store.acquireLease("moderation", now, 600)).not.toBeNull();
    const config = loadConfig({ TYPESAFE_API_KEY: "test-key" });
    expect(await moderationRun(config, store)).toBeNull();
    expect(
      store.db.prepare("SELECT COUNT(*) AS n FROM moderation_verdict").get(),
    ).toEqual({ n: 0 });
  });
});

describe("moderation runs", () => {
  const pass = {
    classified: 3,
    hidden: 1,
    failed: 1,
    cost: 0.001,
    stopped: null,
  } as const;

  it("bank the backlog the pass left, and total a window", async () => {
    const store = await seeded();
    await store.putSealedReveals([
      { txHash: SEALED.txHash, responseIndex: 0, response: null },
    ]);
    await store.putVerdict(verdict("survey", refKey(S1.ref)), false);
    await store.putModerationMiss({
      kind: "survey",
      key: refKey(S2.ref),
      misses: 10,
      checkedAt: NOW,
      retryAt: NOW + 180,
      error: "document: gone",
    });
    expect(await store.lastModerationRun()).toBeNull();
    await store.putModerationRun(JEV, {
      ...pass,
      startedAt: NOW - 600,
      durationMs: 900,
      stopped: "classifier failed",
    });
    await store.putModerationRun(JEV, {
      ...pass,
      startedAt: NOW,
      durationMs: 1200,
    });
    expect(await store.lastModerationRun()).toEqual({
      ...pass,
      startedAt: NOW,
      durationMs: 1200,
      unclassifiedSurveys: 1,
      unclassifiedResponses: 2,
      retrying: 1,
    });
    expect(await store.moderationTotalsSince(NOW - 86_400)).toEqual({
      runs: 2,
      classified: 6,
      hidden: 2,
      failed: 2,
      classifierFailures: 1,
      cost: 0.002,
    });
    expect(await store.moderationTotalsSince(NOW + 1)).toEqual({
      runs: 0,
      classified: 0,
      hidden: 0,
      failed: 0,
      classifierFailures: 0,
      cost: 0,
    });
  });

  it("prune rows past the retention", async () => {
    const store = await seeded();
    const at = (startedAt: number) =>
      store.putModerationRun(JEV, { ...pass, startedAt, durationMs: 1 });
    await at(NOW - OPERATIONAL_RETENTION_SECONDS - 1);
    await at(NOW);
    expect((await store.moderationTotalsSince(0)).runs).toBe(1);
  });

  it("are recorded by a scheduled run, its stop included", async () => {
    const store = await seeded();
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));
    try {
      const config = loadConfig({ TYPESAFE_API_KEY: "test-key" });
      const run = await moderationRun(config, store);
      expect(run?.stopped).toBe("classifier failed");
    } finally {
      vi.unstubAllGlobals();
    }
    expect(await store.lastModerationRun()).toMatchObject({
      classified: 0,
      stopped: "classifier failed",
      unclassifiedSurveys: 2,
    });
  });

  it("are served counts only, cost left out", async () => {
    const store = await seeded();
    const now = Math.floor(Date.now() / 1000);
    await store.putModerationRun(JEV, {
      ...pass,
      startedAt: now - 60,
      durationMs: 1200,
    });
    const app = createApp(loadConfig({ TYPESAFE_API_KEY: "k" }), store);
    const res = await app.request("/api/moderation");
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(await res.json()).toEqual({
      enabled: true,
      lastRun: {
        ageSeconds: expect.any(Number),
        durationMs: 1200,
        classified: 3,
        hidden: 1,
        failed: 1,
        stopped: null,
      },
      backlog: {
        unclassifiedSurveys: 2,
        unclassifiedResponses: 1,
        retrying: 0,
      },
      last24h: {
        runs: 1,
        classified: 3,
        hidden: 1,
        failed: 1,
        classifierFailures: 0,
      },
    });

    const off = await createApp(loadConfig({}), testStore()).request(
      "/api/moderation",
    );
    expect(await off.json()).toMatchObject({
      enabled: false,
      lastRun: null,
      backlog: null,
      last24h: { runs: 0 },
    });
  });
});
