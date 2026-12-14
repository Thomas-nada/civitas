/**
 * Automated moderation (ARCHITECTURE.md §11): one pass classifies the stored
 * surveys and responses against their available presentation text. A recovered
 * document can change the verdict and automatic visibility through `hide_log`.
 *
 * Bounded per run, in items, document fetches and time, so a backlog drains
 * over several runs. Each verdict is written as it arrives, so a run cut
 * short loses only the call in flight. A failed call leaves visibility unchanged and is
 * tried again on the backoff; a classifier failure also ends the run, so an
 * outage costs one call per run rather than a miss on every item.
 */

import type { ContentAnchor, SurveyResponse } from "cip-179";
import { fetchAnchorJson } from "cip-179/content";
import {
  decodeResponseRecord,
  decodeSurveyRecord,
  fromJsonSafe,
} from "cip-179/tally";
import {
  jev,
  JEV_HIDE_THRESHOLD,
  presented,
  renderFields,
  responseFields,
  surveyFields,
  topScore,
  type Provider,
} from "cardano-tessera-moderation";

import { cappedRetryAt } from "./backoff";
import type { ServerConfig } from "./config";
import { upstreamMeter } from "./meter";
import {
  LEASE_SECONDS,
  type BackendStore,
  type Classifier,
  type ModerationKind,
  type ModerationPass,
  type ModerationStore,
  type ResponseToClassify,
  type SurveyToClassify,
  type VerdictContext,
} from "./store";

/** Items one run classifies at most. */
export const ITEMS_PER_RUN = 100;

/**
 * Content documents one run fetches at most: an `ipfs://` one races up to
 * five gateways.
 */
export const DOCUMENTS_PER_RUN = 10;

/** A classification call that takes longer fails, and is tried again later. */
export const CALL_TIMEOUT_MS = 20_000;

/**
 * How long a run starts new items for. The item in flight when it ends may
 * still fetch a document and wait out a call, so a run's time limit must
 * exceed this by {@link RUN_TAIL_SECONDS}.
 */
export const RUN_SECONDS = 120;

/** A document race's worst case plus a call timing out, rounded up. */
export const RUN_TAIL_SECONDS = 60;

/** Error text kept on a miss: enough to tell the cause. */
const ERROR_CHARS = 200;

/** A survey's definition as shown, under its banked document if it has one. */
const shownDefinition = (record: string, document: string | null) =>
  presented(
    decodeSurveyRecord(JSON.parse(record)).definition,
    document === null ? undefined : JSON.parse(document),
  );

/** What the classifier is given for a stored survey. */
export const surveyText = (
  row: Omit<SurveyToClassify, "misses" | "fallbackId">,
): string =>
  renderFields(surveyFields(shownDefinition(row.record, row.document)));

/**
 * What the classifier is given for a stored response: its revealed answers
 * when it was sealed, so empty for one that did not decrypt.
 */
export function responseText(
  row: Omit<ResponseToClassify, "misses" | "fallbackId">,
): string {
  const { response } = decodeResponseRecord(JSON.parse(row.record));
  const shown: SurveyResponse | null =
    response.answers.type === "public"
      ? response
      : row.revealed === null
        ? null
        : (fromJsonSafe(JSON.parse(row.revealed)) as SurveyResponse);
  if (shown === null) return "";
  return renderFields(
    responseFields(shown, shownDefinition(row.survey, row.document)),
  );
}

export interface ModerationRun {
  readonly provider: Provider;
  readonly threshold: number;
  readonly nowSec: number;
  /** Epoch ms after which no new item starts. */
  readonly deadlineMs: number;
  /** Fetches and hash-verifies a survey's content document. */
  readonly fetchDocument?: (anchor: ContentAnchor) => Promise<unknown>;
}

export async function moderate(
  store: ModerationStore,
  run: ModerationRun,
): Promise<ModerationPass> {
  const { provider, threshold, nowSec } = run;
  const fetchDocument = run.fetchDocument ?? ((a) => fetchAnchorJson(a));
  const classifier: Classifier = {
    provider: provider.name,
    model: provider.model,
  };
  let classified = 0;
  let hidden = 0;
  let failed = 0;
  let cost = 0;

  const miss = async (
    kind: ModerationKind | "document",
    key: string,
    misses: number,
    error: string,
  ): Promise<void> => {
    failed++;
    console.warn(`moderation: ${kind} ${key}: ${error}`);
    const next = { misses: misses + 1, checkedAt: nowSec };
    await store.putModerationMiss({
      kind,
      key,
      ...next,
      retryAt: cappedRetryAt(next),
      error: error.slice(0, ERROR_CHARS),
    });
  };

  async function classifyRow<T extends SurveyToClassify | ResponseToClassify>(
    kind: ModerationKind,
    row: T,
    surveyRecord: string,
    render: (row: T) => string,
  ): Promise<boolean> {
    const text = render(row);
    if (row.fallbackId && text === render({ ...row, document: null })) {
      await store.confirmFallback(row.fallbackId);
      return true;
    }
    const provisional =
      row.document === null &&
      !!JSON.parse(surveyRecord).definition.contentAnchor;
    const context: VerdictContext = row.fallbackId
      ? "recovered"
      : provisional
        ? "fallback"
        : "complete";
    const { key, misses } = row;
    const base = {
      id: crypto.randomUUID(),
      kind,
      key,
      ...classifier,
      threshold,
      at: nowSec,
    };
    if (text === "") {
      await store.putVerdict(
        { ...base, scores: null, top: 0, cost: null },
        false,
        context,
      );
      return true;
    }
    let verdict;
    try {
      verdict = await provider.classify(
        text,
        AbortSignal.timeout(CALL_TIMEOUT_MS),
      );
    } catch (error) {
      await miss(kind, key, misses, `classifier: ${message(error)}`);
      return false;
    }
    const top = topScore(verdict);
    classified++;
    cost += verdict.cost ?? 0;
    const scores = JSON.stringify(verdict.scores);
    const verdictRow = { ...base, scores, top, cost: verdict.cost ?? null };
    if (await store.putVerdict(verdictRow, top >= threshold, context)) hidden++;
    return true;
  }

  // Leave time for classification even when every gateway is slow.
  const documentDeadline = Math.min(
    run.deadlineMs,
    Date.now() + (RUN_SECONDS / 2) * 1000,
  );
  for (const row of await store.documentsToFetch(nowSec, DOCUMENTS_PER_RUN)) {
    if (Date.now() >= documentDeadline) break;
    const { contentAnchor } = decodeSurveyRecord(
      JSON.parse(row.record),
    ).definition;
    let document: string;
    try {
      document = JSON.stringify(await fetchDocument(contentAnchor!));
    } catch (error) {
      await miss(
        "document",
        row.key,
        row.misses,
        `document: ${message(error)}`,
      );
      continue;
    }
    await store.putSurveyContent(row.key, document);
  }

  const surveys = await store.surveysToClassify(
    classifier,
    nowSec,
    ITEMS_PER_RUN,
  );
  for (const row of surveys) {
    if (Date.now() >= run.deadlineMs) return pass("deadline");
    if (!(await classifyRow("survey", row, row.record, surveyText)))
      return pass("classifier failed");
  }
  const responses = await store.responsesToClassify(
    classifier,
    nowSec,
    ITEMS_PER_RUN - surveys.length,
  );
  for (const row of responses) {
    if (Date.now() >= run.deadlineMs) return pass("deadline");
    if (!(await classifyRow("response", row, row.survey, responseText)))
      return pass("classifier failed");
  }
  return pass(null);

  function pass(stopped: ModerationPass["stopped"]): ModerationPass {
    return { classified, hidden, failed, cost, stopped };
  }
}

const message = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

/** The threshold in force: the override if set, else the evaluated one. */
export function hideThreshold(config: ServerConfig): number {
  const t = config.hideThreshold ?? JEV_HIDE_THRESHOLD;
  if (!(t > 0 && t <= 1)) {
    throw new Error("JEV_HIDE_THRESHOLD must be a number in (0, 1]");
  }
  return t;
}

/**
 * One scheduled run: nothing at all without the key, else one pass under the
 * moderation lease, its document fetches metered as anchor requests, recorded
 * in `moderation_run` for the status page.
 */
export async function moderationRun(
  config: ServerConfig,
  store: BackendStore,
): Promise<ModerationPass | null> {
  if (!config.typesafeKey) return null;
  const threshold = hideThreshold(config);
  const nowSec = Math.floor(Date.now() / 1000);
  const lease = await store.acquireLease("moderation", nowSec, LEASE_SECONDS);
  if (!lease) {
    console.log("moderation skipped: another run holds the lease");
    return null;
  }
  const meter = upstreamMeter(store);
  const startedMs = Date.now();
  const provider = jev(config.typesafeKey);
  try {
    const pass = await moderate(store, {
      provider,
      threshold,
      nowSec,
      deadlineMs: Date.now() + RUN_SECONDS * 1000,
      fetchDocument: (anchor) =>
        fetchAnchorJson(anchor, { onRequest: meter.hook("anchor") }),
    });
    await store.putModerationRun(
      { provider: provider.name, model: provider.model },
      { startedAt: nowSec, durationMs: Date.now() - startedMs, ...pass },
    );
    const dollars = pass.cost.toFixed(4);
    const stopped = pass.stopped ? `, stopped: ${pass.stopped}` : "";
    console.log(
      `moderation: ${pass.classified} classified, ${pass.hidden} hidden, ` +
        `${pass.failed} failed, ${dollars} USD${stopped}`,
    );
    return pass;
  } finally {
    await meter
      .drain(nowSec)
      .catch((e) => console.warn(`moderation metering failed: ${String(e)}`));
    await store
      .releaseLease("moderation", lease)
      .catch((e) =>
        console.warn(`moderation lease release failed: ${String(e)}`),
      );
  }
}

/**
 * Moderate now, then every `moderationSeconds`, when the key is set. Returns a
 * stop function. The interval is unref'd so it never keeps the process alive
 * on its own.
 */
export function startModerationLoop(
  config: ServerConfig,
  store: BackendStore,
): () => void {
  if (!config.typesafeKey) return () => {};
  const tick = (): void => {
    moderationRun(config, store).catch((e) =>
      console.warn(`moderation run failed: ${String(e)}`),
    );
  };
  tick();
  const handle = setInterval(tick, config.moderationSeconds * 1000);
  handle.unref?.();
  return () => clearInterval(handle);
}
