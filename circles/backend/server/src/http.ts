/**
 * The HTTP contract `IndexerDataSource` speaks (`backend/ARCHITECTURE.md`
 * §2, §5.1, §7), versioned by `API_VERSION` and described normatively in
 * `README.md`; `CHANGELOG.md` records every change to it. Every body is typed
 * against the `cardano-tessera-client` payload it serves, in wire form. Routes
 * mirror the `DataSource` seam one-to-one:
 *   - GET /health                         liveness, served network, apiVersion
 *   - GET /api/surveys                    Explore-list payload: surveys + tip +
 *                                         gov links + raw cancellations +
 *                                         deduped per-survey response counts +
 *                                         per-survey final states — a page of
 *                                         the list, the refs a caller names,
 *                                         or what changed since a cursor
 *   - GET /api/surveys/{txHash}/{index}   one survey's self-contained bundle:
 *                                         definition, ALL its responses (sealed
 *                                         ciphertexts included), cancellations
 *   - GET /api/responded?credentials=     survey keys with a response from any
 *                                         of the given credentials, each in the
 *                                         core `credentialKey` form
 *                                         ("key:<hex>" | "script:<hex>", comma-
 *                                         separated — a wallet controls both a
 *                                         payment and a stake credential, so one
 *                                         request carries the whole identity)
 *   - GET /api/responses/{txHash}         the responses that transaction
 *                                         carried — coordinates and identity,
 *                                         no records; how a mirror settles an
 *                                         optimistic row for its own submission
 *   - GET /api/tip                        near-live chain tip (short cache)
 *   - GET /api/tx_status                  live confirmation counts
 *   - GET /api/pparams                    latest-epoch protocol parameters, so
 *                                         the browser builds txs tokenlessly
 *
 * `/api/tip` sits behind a ~20 s memo: a burst of requests (many tabs, a refresh
 * storm) collapses into at most one upstream Koios call per window, and the tip
 * moves every ~20 s anyway. `/api/pparams` is keyed by epoch instead, because
 * that is when protocol parameters can change at all.
 *
 * Transfer economics: every snapshot-derived route carries an `ETag` versioned
 * by `fetchedAt` — the body only changes when a refresh lands, so a browser
 * revalidation between refreshes is a 304 with no body. Each route reads only
 * the rows it serves: the refresh materializes the snapshot into `survey_index`
 * and `response` rows, so no request cost scales with the whole corpus.
 *
 * A plain Hono app, so any runtime with a fetch handler can serve it; the
 * local process runs it under `@hono/node-server` (`main.ts`).
 */

import { Hono } from "hono";
import type { Context } from "hono";
import { cors } from "hono/cors";

import type {
  CancellationRecord,
  GovLink,
  ResponseRecord,
  SurveyRecord,
} from "cip-179/domain";
import { toJsonSafe, type JsonSafe } from "cip-179/tally";
import {
  API_VERSION,
  DEFAULT_CLOSED_SECTION_LIMIT,
  DEFAULT_PAGE_LIMIT,
  DEFAULT_SECTION_LIMIT,
  MAX_CREDENTIALS,
  MAX_PAGE_LIMIT,
  MAX_TX_STATUS_HASHES,
  SECONDS_PER_EPOCH,
  SURVEY_KEY_RE,
  SURVEY_SECTIONS,
  firstSlot,
  isSurveyListFilter,
  type BackendHealth,
  type BackendLiveness,
  type RespondedPayload,
  type Settling,
  type SurveyBundlePayload,
  type SurveyChangesPayload,
  type SurveyListPayload,
  type SurveyFinalState,
  type TxResponsesPayload,
} from "cardano-tessera-client";
import {
  encodeResponseCursor,
  encodeSurveyCursor,
  isOpenSection,
  parseResponseCursor,
  parseSurveyCursor,
  searchTermsOf,
} from "cardano-tessera-core";
import { KoiosDataSource } from "cardano-tessera-koios";

import type { ChangesCursor } from "./changes";
import {
  advanceAxis,
  changesCursorAt,
  encodeChangesCursor,
  parseChangesCursor,
} from "./changes";
import type { ServerConfig } from "./config";
import { redactGovLinks, redactResponse, withoutHidden } from "./hiding";
import { upstreamMeter } from "./meter";
import {
  rowFinalState,
  snapshotHidden,
  snapshotListCounts,
  snapshotTip,
  sumUpstream,
  validationKey,
  type BackendStore,
  type SnapshotMeta,
  type SurveyIndexRow,
  type SurveySectionRow,
} from "./store";

/** How long `/api/tip` reuses one upstream Koios call. */
const UPSTREAM_TTL_MS = 20_000;

/**
 * Responses per page of a survey bundle — fixed, with no request parameter to
 * override it. Every consumer of a bundle wants the whole response set (it is a
 * tally input, not a scrolling view), so a smaller page would only add round
 * trips and a larger one would unbound the read this page size exists to bound.
 */
const RESPONSES_PER_PAGE = 200;

/**
 * `/api/moderation`. Kept out of `cardano-tessera-client`: only this
 * deployment's app reads it, and it types the body itself.
 */
export interface ModerationHealth {
  /** Whether this deployment has the classifier's key. */
  readonly enabled: boolean;
  /** The most recent pass, null before the first. */
  readonly lastRun: {
    readonly ageSeconds: number;
    readonly durationMs: number;
    readonly classified: number;
    readonly hidden: number;
    readonly failed: number;
    readonly stopped: "deadline" | "classifier failed" | null;
  } | null;
  /** Counted when the last pass ended; null before the first. */
  readonly backlog: {
    readonly unclassifiedSurveys: number;
    readonly unclassifiedResponses: number;
    readonly retrying: number;
  } | null;
  readonly last24h: {
    readonly runs: number;
    readonly classified: number;
    readonly hidden: number;
    readonly failed: number;
    readonly classifierFailures: number;
  };
}

/**
 * Memoize an async producer for `ttlMs`. The in-flight promise is shared, so a
 * burst of concurrent requests triggers a single upstream call; a rejection
 * evicts itself immediately so one failure isn't served for the whole window.
 */
function ttlCache<T>(
  ttlMs: number,
  produce: () => Promise<T>,
): () => Promise<T> {
  let value: Promise<T> | null = null;
  let expiresAt = 0;
  return () => {
    if (!value || Date.now() >= expiresAt) {
      const p = produce();
      value = p;
      expiresAt = Date.now() + ttlMs;
      p.catch(() => {
        if (value === p) value = null;
      });
    }
    return value;
  };
}

/**
 * Memoize an async producer against a key, recomputing only when the key
 * changes. Sharing and eviction work as in {@link ttlCache}; what differs is
 * what makes the value stale — a fact the caller can observe, rather than the
 * passage of time.
 */
export function keyedCache<K, T>(
  keyOf: () => Promise<K>,
  produce: () => Promise<T>,
): () => Promise<T> {
  let value: Promise<T> | null = null;
  let cachedKey: K | undefined;
  return async () => {
    const key = await keyOf();
    if (!value || key !== cachedKey) {
      const p = produce();
      value = p;
      cachedKey = key;
      p.catch(() => {
        if (value === p) value = null;
      });
    }
    return value;
  };
}

/**
 * The `credentials=` query list in core `credentialKey` form, or null when it
 * is oversized (the caller answers 400).
 */
function credentialsOf(c: Context): string[] | null {
  const list = (c.req.query("credentials") ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  return list.length > MAX_CREDENTIALS ? null : list;
}

/**
 * The `refs=` query list as survey keys (`"<txHash>:<index>"`), or null when a
 * ref is malformed or the list is oversized (the caller answers 400). Only the
 * canonical index form is accepted — a stored key spells its index without
 * leading zeros, so `:01` would silently name nothing.
 */
function refsOf(raw: string): string[] | null {
  const list = raw
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  if (list.length === 0 || list.length > MAX_PAGE_LIMIT) return null;
  return list.every((key) => SURVEY_KEY_RE.test(key)) ? list : null;
}

/**
 * The `since=` query parameter as a position both change axes stand at:
 * everything stamped strictly after it. Null when malformed — a non-integer
 * or a negative instant.
 */
function sinceOf(raw: string): ChangesCursor | null {
  return /^\d+$/.test(raw) ? changesCursorAt(Number(raw)) : null;
}

/**
 * The `limit=` query parameter, rows per section with `sections`; undefined
 * when absent, null when malformed (the caller answers 400).
 */
function limitOf(c: Context): number | undefined | null {
  const raw = c.req.query("limit");
  if (raw === undefined) return undefined;
  const limit = Number(raw);
  return Number.isInteger(limit) && limit >= 1 && limit <= MAX_PAGE_LIMIT
    ? limit
    : null;
}

/** Which of `params` the request carries, for a selection that refuses them. */
const carried = (c: Context, params: readonly string[]): string[] =>
  params.filter((param) => c.req.query(param) !== undefined);

/**
 * The wire form of a set of survey rows — what every selection of
 * `/api/surveys` (a filtered page, the refs a caller names, the rows that
 * changed) answers with.
 * Stored values are already wire-form JSON text, so the body is assembled by
 * parse-and-concatenate, never re-encoded through toJsonSafe. Paging's own
 * `counts` and `nextCursor` ride on top of this.
 */
function surveyListBody(
  rows: readonly SurveyIndexRow[],
  meta: SnapshotMeta,
): JsonSafe<SurveyListPayload> {
  return {
    surveys: rows.map((r) => JSON.parse(r.record) as JsonSafe<SurveyRecord>),
    cancellations: rows.flatMap(
      (r) => JSON.parse(r.cancellations) as JsonSafe<CancellationRecord>[],
    ),
    govLinks: redactGovLinks(
      rows.flatMap((r) => JSON.parse(r.govLinks) as GovLink[]),
      snapshotHidden(meta).govAction,
    ),
    tip: snapshotTip(meta),
    responseCounts: Object.fromEntries(
      rows.map((r) => [r.surveyKey, r.responseCount]),
    ),
    // Every row gets an entry, `{}` where nothing counts: a client must be
    // able to tell "no counted response" from "this source does not audit".
    countedByRole: Object.fromEntries(
      rows.map((r) => [
        r.surveyKey,
        JSON.parse(r.countedByRole) as Record<string, number>,
      ]),
    ),
    finalState: Object.fromEntries(
      rows.flatMap((r): [string, SurveyFinalState][] => {
        const state = rowFinalState(r);
        return state ? [[r.surveyKey, state]] : [];
      }),
    ),
    ...(meta.settling !== null && {
      settling: JSON.parse(meta.settling) as Settling,
    }),
    ...(meta.incomplete && { incomplete: true }),
    fetchedAt: meta.fetchedAt,
  };
}

/**
 * Shared conditional-request handling for snapshot-derived routes. The body of
 * each is fully determined by which refresh produced it, so `fetchedAt` is the
 * version: `no-cache` makes the browser revalidate every time, and an unchanged
 * snapshot answers 304 with no body — checked BEFORE any row is read, so a
 * revalidation costs one envelope lookup. (The ETag doesn't need to encode the
 * query/path: caches key entries by full URL.)
 */
function notModified(c: Context, etag: string): boolean {
  c.header("Cache-Control", "no-cache");
  c.header("ETag", etag);
  return c.req.header("If-None-Match") === etag;
}

export function createApp(config: ServerConfig, store: BackendStore): Hono {
  const app = new Hono();
  // The read API is public, cookieless data meant for browser consumption from
  // a different origin (the app may be served separately from this serving
  // tier). Permissive CORS is the right default — there is no credential to
  // protect, and `IndexerDataSource` sends no cookies. Restrict `origin` here
  // if a deployment ever needs to. `/health` is included because the app reads
  // it cross-origin too: `IndexerDataSource` checks the backend's network
  // against its own before trusting the snapshot.
  app.use("/api/*", cors());
  app.use("/health", cors());
  // Passthroughs to Koios. `tip`/`pparams` carry the operator's Koios identity
  // (`config.app.koiosToken`) — the memos above cap them at one upstream call
  // per window and per epoch respectively, so they can't burn quota even though
  // `pparams` feeds the (necessary) submit flow. `tx_status` is uncached
  // comfort traffic (post-submit confirmation polling), so it goes through a
  // SEPARATE source with its own token (`config.passthroughKoiosToken`, default
  // unauthenticated): a flood of `/api/tx_status` can only exhaust that
  // isolated quota, never the identity refresh/validate/finalize rely on for
  // artifact *correctness*.
  // Serving-path Koios calls spend the same daily quotas the refresh does, so
  // they are metered too — a 24 h total summed from refresh runs alone would
  // report the operator's identity as quieter than it is. The drain runs after
  // the handler rather than from the hook: only there is there a request still
  // alive to keep the write from being cancelled.
  const meter = upstreamMeter(store);
  app.use(async (_c, next) => {
    try {
      await next();
    } finally {
      await meter
        .drain(Math.floor(Date.now() / 1000))
        .catch((err: unknown) =>
          console.warn(`upstream tally failed: ${String(err)}`),
        );
    }
  });
  const source = new KoiosDataSource(
    config.app,
    undefined,
    undefined,
    meter.hook("koios"),
  );
  const convenienceSource = new KoiosDataSource(
    config.app,
    () => config.passthroughKoiosToken,
    undefined,
    meter.hook("koios-passthrough"),
  );
  // The near-live fields are read fresh on every miss; only the tip's
  // `gov_action_lifetime` comes from the stored snapshot, and only while the
  // chain is still in the epoch that snapshot named. The route would otherwise
  // spend a second Koios call re-reading a parameter that is fixed for the
  // epoch — the one part of a "near-live" tip that cannot move.
  const cachedTip = ttlCache(UPSTREAM_TTL_MS, async () => {
    const meta = await store.snapshotMeta();
    return source.chainTip(meta ? snapshotTip(meta) : null);
  });
  // Protocol parameters are fixed within an epoch, so the epoch is the cache
  // key and a second read inside one could only return what is already held.
  // The epoch is this tier's own — the stored snapshot's — which costs a row
  // read instead of a Koios call and, for the one refresh interval after a
  // boundary, holds the previous epoch's parameters. Before the first snapshot
  // there is no epoch to key on: one read then serves until a refresh lands.
  const cachedPParams = keyedCache(
    async () => {
      const meta = await store.snapshotMeta();
      return meta ? snapshotTip(meta).epoch : null;
    },
    async () => toJsonSafe(await source.protocolParameters()),
  );

  app.get("/health", (c) => {
    const body: BackendLiveness = {
      ok: true,
      network: config.app.network,
      apiVersion: API_VERSION,
    };
    return c.json(body);
  });

  // The 24 h aggregates only move when a refresh run lands (every run writes a
  // row, failures included — so a string of failed refreshes still re-keys
  // this) plus the serving-path tally buckets, which are near-zero. The latest
  // run's start is therefore the version, read for one row per hit instead of
  // the full 24 h scans. The hour bucket bounds the sliding window's drift for
  // the one state the run key can't see: a cron that stopped writing rows
  // entirely would otherwise serve its final 24 h totals forever.
  const cachedHealthAggregates = keyedCache(
    async () =>
      `${(await store.lastRefreshRun())?.startedAt ?? -1}:` +
      `${Math.floor(Date.now() / 3_600_000)}`,
    async () => {
      const now = Math.floor(Date.now() / 1000);
      const [lastRun, runs, calls, scan] = await Promise.all([
        store.lastRefreshRun(),
        store.refreshTotalsSince(now - 86_400),
        store.upstreamTotalsSince(now - 86_400),
        store.scanState().then((bank) => bank.walker),
      ]);
      // Only a refresh validates, so before the first run there is no backlog.
      if (!lastRun) {
        return { lastRefresh: null, runs, calls, validationBacklog: 0, scan };
      }
      // Served at the top level, so it leaves the run row.
      const { validationBacklog, ...lastRefresh } = lastRun;
      return { lastRefresh, runs, calls, validationBacklog, scan };
    },
  );

  // Operational metrics for the app's health footer ({@link BackendHealth}).
  // Tiny body, no ETag games: the snapshot age must stay live even when the
  // snapshot (and so the /api/surveys ETag) hasn't moved, so this is served
  // fresh — only the aggregates above are memoized per refresh generation.
  app.get("/api/health", async (c) => {
    const now = Math.floor(Date.now() / 1000);
    const [meta, { lastRefresh, runs, calls, validationBacklog, scan }] =
      await Promise.all([store.snapshotMeta(), cachedHealthAggregates()]);
    const body: BackendHealth = {
      network: config.app.network,
      apiVersion: API_VERSION,
      commit: config.commit ?? null,
      snapshot: meta
        ? { fetchedAt: meta.fetchedAt, ageSeconds: now - meta.fetchedAt }
        : null,
      lastRefresh,
      scan: scan && {
        cursorSlot: scan.cursor?.slot ?? null,
        caughtUp: scan.caughtUp,
      },
      last24h: {
        ...runs,
        upstreamRequests: sumUpstream(calls),
        koiosCalls: calls.koios,
        passthroughCalls: calls["koios-passthrough"],
      },
      validationBacklog,
      quotas: {
        refreshSecondsPerRun: config.refreshMaxSeconds ?? null,
        koiosCallsPerDay: config.koiosDailyLimit ?? null,
      },
    };
    c.header("Cache-Control", "no-store");
    return c.json(body);
  });

  // The app's unlinked /moderation page. Public, so counts only: no key, no
  // error text, nothing that would lead to hidden content. Reads the last
  // run's row and a day of run rows, never the archive.
  app.get("/api/moderation", async (c) => {
    const now = Math.floor(Date.now() / 1000);
    const [last, day] = await Promise.all([
      store.lastModerationRun(),
      store.moderationTotalsSince(now - 86_400),
    ]);
    const body: ModerationHealth = {
      enabled: config.typesafeKey !== undefined,
      lastRun: last && {
        ageSeconds: now - last.startedAt,
        durationMs: last.durationMs,
        classified: last.classified,
        hidden: last.hidden,
        failed: last.failed,
        stopped: last.stopped,
      },
      backlog: last && {
        unclassifiedSurveys: last.unclassifiedSurveys,
        unclassifiedResponses: last.unclassifiedResponses,
        retrying: last.retrying,
      },
      last24h: {
        runs: day.runs,
        classified: day.classified,
        hidden: day.hidden,
        failed: day.failed,
        classifierFailures: day.classifierFailures,
      },
    };
    c.header("Cache-Control", "no-store");
    return c.json(body);
  });

  // The paged Explore list, answered from the refresh-materialized
  // `survey_index` rows. Query params mirror `cardano-tessera-core`'s
  // `SurveyListParams`; semantics (ordering, filters, counts, cursor) are the
  // core `pageSurveyList` spec, implemented in SQL (`sqlBuilders.ts`). The
  // final-state overlay is baked into the rows at refresh time, consistent
  // with the snapshot the ETag versions.
  app.get("/api/surveys", async (c) => {
    const meta = await store.snapshotMeta();
    if (!meta) return c.json({ error: "snapshot not ready" }, 503);

    // Naming the surveys is a second selection, not a variant of the first: a
    // set of references has no order to page and no filter to count over, so
    // the paging parameters are refused rather than silently ignored. A ref
    // that names no stored row is simply absent from the answer — a mirror
    // asks for what it holds, and a rolled-back survey is legitimately gone.
    const refsRaw = c.req.query("refs");
    if (refsRaw !== undefined) {
      if (notModified(c, `W/"surveys-${meta.fetchedAt}"`))
        return c.body(null, 304);
      if (
        carried(c, [
          "filter",
          "cursor",
          "q",
          "limit",
          "sections",
          "changes",
          "since",
        ]).length > 0
      )
        return c.json(
          {
            error:
              "refs is exclusive with filter, cursor, q, limit, sections, changes and since",
          },
          400,
        );
      const keys = refsOf(refsRaw);
      if (!keys) return c.json({ error: "malformed refs" }, 400);
      const rows = withoutHidden(
        await store.surveyRowsByKeys(keys),
        (r) => r.surveyKey,
        snapshotHidden(meta).survey,
      );
      return c.json(surveyListBody(rows, meta));
    }

    const asked = limitOf(c);
    if (asked === null) return c.json({ error: "malformed limit" }, 400);
    const limit = asked ?? DEFAULT_PAGE_LIMIT;

    // The third selection: what changed since a position — one this server
    // minted (`changes`), or one the caller names (`since=<unix seconds>`).
    // Rows are read in their own keyset order, `(changed_at, survey_key)`,
    // and removals from the tombstones in theirs, both at or below the
    // published generation — so a refresh landing mid-walk is invisible, and
    // a row still to be stamped by a run in flight cannot be skipped past. No
    // filter: a row leaving a filter is neither returned nor tombstoned, and
    // `active`/`sealed`/`public` turn with the epoch with no row write at all,
    // so a filtered delta could not be complete. The consumer filters locally.
    const changesRaw = c.req.query("changes");
    const sinceRaw = c.req.query("since");
    if (changesRaw !== undefined || sinceRaw !== undefined) {
      const named = changesRaw !== undefined ? "changes" : "since";
      const others = carried(c, [
        "filter",
        "cursor",
        "q",
        "sections",
        "credentials",
        "changes",
        "since",
      ]).filter((param) => param !== named);
      if (others.length > 0)
        return c.json(
          { error: `${named} is exclusive with ${others.join(", ")}` },
          400,
        );
      // A named instant is a position both axes stand at, so it walks the
      // same reads. Above the published generation it selects an empty range
      // and the answer carries a cursor at that generation: clock skew costs
      // a consumer one empty page, not an error.
      const cursor =
        changesRaw !== undefined
          ? parseChangesCursor(changesRaw)
          : sinceOf(sinceRaw!);
      if (!cursor) return c.json({ error: `malformed ${named}` }, 400);
      if (notModified(c, `W/"surveys-${meta.fetchedAt}"`))
        return c.body(null, 304);
      // One extra row per axis decides where its position lands.
      const changes = await store.surveyChanges(
        cursor,
        meta.fetchedAt,
        limit + 1,
        snapshotHidden(meta).survey,
      );
      const body: JsonSafe<SurveyChangesPayload> = {
        ...surveyListBody(changes.rows.slice(0, limit), meta),
        removed: changes.removed.slice(0, limit).map((r) => r.surveyKey),
        nextCursor: encodeChangesCursor({
          rows: advanceAxis(
            changes.rows.map((r) => ({ stamp: r.changedAt, key: r.surveyKey })),
            limit,
            meta.fetchedAt,
          ),
          removed: advanceAxis(
            changes.removed.map((r) => ({
              stamp: r.deletedAt,
              key: r.surveyKey,
            })),
            limit,
            meta.fetchedAt,
          ),
        }),
      };
      return c.json(body);
    }

    if (notModified(c, `W/"surveys-${meta.fetchedAt}"`))
      return c.body(null, 304);
    const filter = c.req.query("filter") ?? "all";
    if (!isSurveyListFilter(filter))
      return c.json({ error: "unknown filter" }, 400);
    const cursorRaw = c.req.query("cursor");
    const cursor = cursorRaw ? parseSurveyCursor(cursorRaw) : null;
    if (cursorRaw && !cursor) return c.json({ error: "malformed cursor" }, 400);
    // A cursor minted against an older snapshot: still answer it (keyset order
    // is best-effort across generations), but tell the client to refresh page
    // one — rows may have crossed the boundary when their bucket changed.
    const staleCursor =
      cursor?.generation !== undefined && cursor.generation !== meta.fetchedAt;
    const credentials = credentialsOf(c);
    if (!credentials) return c.json({ error: "too many credentials" }, 400);
    const searchTerms = searchTermsOf(c.req.query("q"));
    const hidden = snapshotHidden(meta).survey;

    const tip = snapshotTip(meta);
    // Without a search, every chip but `mine` comes banked in the envelope
    // already in hand, so the request pays only the indexed owner count — or
    // no counting query at all without credentials. A search (counts scope to
    // the matching set) or an unbanked envelope aggregates live.
    const banked = searchTerms.length === 0 ? snapshotListCounts(meta) : null;
    const countsOf = () =>
      banked === null
        ? store.surveyIndexCounts(tip.epoch, credentials, searchTerms, hidden)
        : credentials.length === 0
          ? { ...banked, mine: 0 }
          : store
              .ownedSurveyCount(credentials, hidden)
              .then((mine) => ({ ...banked, mine }));

    // Each Explore section paged on its own: every section's first page in
    // one answer, or one section's next page from its cursor (without counts,
    // which the first answer already gave).
    if (c.req.query("sections") !== undefined) {
      const openLimit = asked ?? DEFAULT_SECTION_LIMIT;
      const closedLimit = asked ?? DEFAULT_CLOSED_SECTION_LIMIT;
      const q = {
        tipEpoch: tip.epoch,
        hidden,
        filter,
        credentials,
        searchTerms,
        epochStartSlot: firstSlot(config.app.network, tip.epoch),
        epochLength: SECONDS_PER_EPOCH[config.app.network],
        // One extra row a section decides its `nextCursor`.
        limit: openLimit + 1,
        closedLimit: closedLimit + 1,
      };
      const pageOf = (section: number, rows: readonly SurveySectionRow[]) => {
        const limit = isOpenSection(section) ? openLimit : closedLimit;
        const page = rows.slice(0, limit);
        const last = page[page.length - 1];
        return {
          page,
          nextCursor:
            rows.length > limit && last
              ? encodeSurveyCursor({
                  bucket: last.bucket,
                  slot: last.sortKey,
                  key: last.surveyKey,
                  generation: meta.fetchedAt,
                })
              : null,
        };
      };
      if (cursor) {
        const { page, nextCursor } = pageOf(
          cursor.bucket,
          await store.surveySectionPage(q, cursor),
        );
        const body: JsonSafe<SurveyListPayload> = {
          ...surveyListBody(page, meta),
          ...(staleCursor && { resync: true }),
          nextCursor,
        };
        return c.json(body);
      }
      const [rows, counts] = await Promise.all([
        store.surveySectionHeads(q),
        countsOf(),
      ]);
      const heads = SURVEY_SECTIONS.map((_, section) => {
        const inSection = rows.filter((r) => r.bucket === section);
        return {
          ...pageOf(section, inSection),
          total: inSection[0]?.total ?? 0,
        };
      });
      const body: JsonSafe<SurveyListPayload> = {
        ...surveyListBody(
          heads.flatMap((h) => h.page),
          meta,
        ),
        counts,
        sections: Object.fromEntries(
          SURVEY_SECTIONS.map((name, section) => {
            const h = heads[section]!;
            return [
              name,
              {
                keys: h.page.map((r) => r.surveyKey),
                total: h.total,
                nextCursor: h.nextCursor,
              },
            ];
          }),
        ) as NonNullable<JsonSafe<SurveyListPayload>["sections"]>,
      };
      return c.json(body);
    }

    const [rows, counts] = await Promise.all([
      store.surveyIndexPage({
        tipEpoch: tip.epoch,
        hidden,
        filter,
        credentials,
        searchTerms,
        cursor,
        // One extra row decides `nextCursor` without a second query.
        limit: limit + 1,
      }),
      countsOf(),
    ]);
    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    const body: JsonSafe<SurveyListPayload> = {
      ...surveyListBody(page, meta),
      ...(staleCursor && { resync: true }),
      counts,
      nextCursor:
        rows.length > limit && last
          ? encodeSurveyCursor({
              bucket: last.bucket,
              slot: last.slot,
              key: last.surveyKey,
              generation: meta.fetchedAt,
            })
          : null,
      // Where a walk of this generation leaves a mirror: a consumer that
      // finished the list without `resync` continues from here with `changes`.
      changesCursor: encodeChangesCursor(changesCursorAt(meta.fetchedAt)),
    };
    return c.json(body);
  });

  // One survey's self-contained bundle, plus the per-response proof verdicts
  // validation already decided. Stored values are already wire-form JSON text,
  // so the body is assembled by parse-and-concatenate — the survey's own rows
  // and nothing else are read.
  app.get("/api/surveys/:txHash/:index", async (c) => {
    const meta = await store.snapshotMeta();
    if (!meta) return c.json({ error: "snapshot not ready" }, 503);
    const txHash = c.req.param("txHash").toLowerCase();
    const index = Number(c.req.param("index"));
    if (!/^[0-9a-f]{64}$/.test(txHash) || !Number.isInteger(index) || index < 0)
      return c.json({ error: "malformed survey ref" }, 404);
    const key = `${txHash}:${index}`;
    const hidden = snapshotHidden(meta);
    // Before the validator, so a client holding an older ETag gets the 451.
    if (hidden.survey.includes(key)) {
      c.header("Cache-Control", "no-cache");
      return c.json({ error: `survey ${key} is unavailable here` }, 451);
    }
    // One ETag for every page: a page is a function of the snapshot and of the
    // cursor, and the cursor travels in the URL the validator is stored against.
    if (notModified(c, `W/"survey-${meta.fetchedAt}"`))
      return c.body(null, 304);
    const cursorRaw = c.req.query("cursor");
    const cursor = cursorRaw ? parseResponseCursor(cursorRaw) : null;
    if (cursorRaw && !cursor) return c.json({ error: "malformed cursor" }, 400);
    // A cursor from an older snapshot: answered from the current one, but
    // flagged, because a bundle is a tally input and a response that crossed
    // the boundary would silently change a result. The collector restarts.
    const staleCursor =
      cursor?.generation !== undefined && cursor.generation !== meta.fetchedAt;
    const bundle = await store.surveyBundle(key, {
      cursor,
      // One extra row decides `nextCursor` without a second query.
      limit: RESPONSES_PER_PAGE + 1,
    });
    if (!bundle) return c.json({ error: `unknown survey ${key}` }, 404);
    const page = bundle.responses.slice(0, RESPONSES_PER_PAGE);
    const last = page[page.length - 1];
    // After the page, and narrowed to it: the survey's whole verdict set is the
    // one read left that would grow with participation.
    const pageKeys = new Set(
      page.map((r) => validationKey(r.txHash, r.responseIndex)),
    );
    const validated = await store.validatedForSurvey(
      key,
      page.map((r) => r.txHash),
    );
    const hiddenResponses = new Set(hidden.response);
    const redactions = page
      .map((r) => validationKey(r.txHash, r.responseIndex))
      .filter((k) => hiddenResponses.has(k));
    const body: JsonSafe<SurveyBundlePayload> = {
      survey: JSON.parse(bundle.record) as JsonSafe<SurveyRecord>,
      responses: page.map((r) => {
        const record = JSON.parse(r.record) as JsonSafe<ResponseRecord>;
        return hiddenResponses.has(validationKey(r.txHash, r.responseIndex))
          ? redactResponse(record)
          : record;
      }),
      cancellations: JSON.parse(
        bundle.cancellations,
      ) as JsonSafe<CancellationRecord>[],
      govLinks: redactGovLinks(
        JSON.parse(bundle.govLinks) as GovLink[],
        hidden.govAction,
      ),
      tip: snapshotTip(meta),
      // Decided credential-proof verdicts only — an omitted key is *pending*,
      // and the client must render it as such, never as failed. Scoped to this
      // page's responses: a transaction can carry one the next page holds.
      verdicts: Object.fromEntries(
        validated.flatMap((r): [string, boolean][] => {
          const k = validationKey(r.txHash, r.responseIndex);
          return r.proofOk !== null && pageKeys.has(k) ? [[k, r.proofOk]] : [];
        }),
      ),
      ...(redactions.length > 0 && { redactions }),
      nextCursor:
        bundle.responses.length > RESPONSES_PER_PAGE && last
          ? encodeResponseCursor({
              slot: last.slot,
              txHash: last.txHash,
              responseIndex: last.responseIndex,
              generation: meta.fetchedAt,
            })
          : null,
      ...(staleCursor && { resync: true }),
      fetchedAt: meta.fetchedAt,
    };
    return c.json(body);
  });

  app.get("/api/responded", async (c) => {
    const meta = await store.snapshotMeta();
    if (!meta) return c.json({ error: "snapshot not ready" }, 503);
    if (notModified(c, `W/"responded-${meta.fetchedAt}"`))
      return c.body(null, 304);
    const credentials = credentialsOf(c);
    if (!credentials) return c.json({ error: "too many credentials" }, 400);
    const body: RespondedPayload = {
      surveyKeys: withoutHidden(
        await store.respondedSurveyKeys(credentials),
        (k) => k,
        snapshotHidden(meta).survey,
      ),
      fetchedAt: meta.fetchedAt,
    };
    return c.json(body);
  });

  // The responses one transaction carried. `/api/responded` answers membership
  // per credential, which cannot tell a replacement from the response it
  // superseded — a mirror holding an optimistic "pending" row for a submission
  // it made needs to know that *that transaction* was indexed. A well-formed
  // hash with no stored responses answers an empty list, never 404: "not
  // indexed yet" is the ordinary state this route reports, and its consumer
  // reads any non-2xx as an outage.
  app.get("/api/responses/:txHash", async (c) => {
    const meta = await store.snapshotMeta();
    if (!meta) return c.json({ error: "snapshot not ready" }, 503);
    const txHash = c.req.param("txHash").toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(txHash))
      return c.json({ error: "malformed tx hash" }, 404);
    if (notModified(c, `W/"responses-${meta.fetchedAt}"`))
      return c.body(null, 304);
    const body: TxResponsesPayload = {
      responses: (await store.responsesByTx(txHash)).map(
        ({ surveyKey, responseIndex, role, credential, slot }) => ({
          surveyKey,
          responseIndex,
          role,
          credential,
          slot,
        }),
      ),
      fetchedAt: meta.fetchedAt,
    };
    return c.json(body);
  });

  // Final tally artifacts (TALLY-SPEC §5), content-addressed. The stored
  // canonical JSON, whose `tally` section is the hashed bytes, is served
  // verbatim, with the hash as a strong ETag. Only the by-hash address is
  // cached for good: a survey's artifact is re-emitted under a new hash when
  // the ruleset changes its shape, so the by-survey address revalidates.
  const serveArtifact = (
    c: Context,
    row: { artifact: string; artifactHash: string } | null,
    cacheControl: string,
  ): Response => {
    if (!row) return c.json({ error: "no artifact" }, 404);
    const etag = `"${row.artifactHash}"`;
    c.header("ETag", etag);
    c.header("Cache-Control", cacheControl);
    if (c.req.header("If-None-Match") === etag) return c.body(null, 304);
    return c.body(row.artifact, 200, { "Content-Type": "application/json" });
  };

  app.get("/api/surveys/:txHash/:index/artifact", async (c) => {
    const txHash = c.req.param("txHash").toLowerCase();
    const index = Number(c.req.param("index"));
    if (!/^[0-9a-f]{64}$/.test(txHash) || !Number.isInteger(index) || index < 0)
      return c.json({ error: "malformed survey ref" }, 404);
    return serveArtifact(
      c,
      await store.artifactBySurvey(`${txHash}:${index}`),
      "no-cache",
    );
  });

  app.get("/api/artifacts/:hash", async (c) => {
    const hash = c.req.param("hash").toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(hash))
      return c.json({ error: "malformed artifact hash" }, 404);
    return serveArtifact(
      c,
      await store.artifactByHash(hash),
      "public, max-age=31536000, immutable",
    );
  });

  app.get("/api/tip", async (c) => {
    const tip = await cachedTip();
    return c.json(tip);
  });

  app.get("/api/tx_status", async (c) => {
    const hashes = (c.req.query("hashes") ?? "")
      .split(",")
      .map((h) => h.trim().toLowerCase())
      .filter(Boolean);
    // Cheap forwarding hygiene: never relay an oversized or non-hex list
    // upstream. (An empty list is fine — `txStatus([])` short-circuits to `{}`.)
    if (hashes.length > MAX_TX_STATUS_HASHES)
      return c.json({ error: "too many tx hashes" }, 400);
    if (!hashes.every((h) => /^[0-9a-f]{64}$/.test(h)))
      return c.json({ error: "malformed tx hash" }, 400);
    // Segregated identity: comfort polling is quota-isolated from the critical
    // Koios path (see `convenienceSource` above).
    const statuses = await convenienceSource.txStatus(hashes);
    return c.json(Object.fromEntries(statuses));
  });

  // Latest-epoch protocol parameters, so the browser can build a transaction
  // (`build({ fullProtocolParameters })`) without querying Koios itself — the
  // last thing that otherwise needed a client-side Koios token. Wire-encoded
  // (bigints → decimal strings) like the snapshot.
  app.get("/api/pparams", async (c) => {
    return c.json(await cachedPParams());
  });

  return app;
}
