/**
 * Snapshot storage — the repository interface and the driver port under it.
 *
 * The read-path snapshot is content the browser used to re-fetch on every load;
 * here it is computed once server-side and stored, materialized as the rows the
 * serving routes read directly (`materialize.ts` turns a scan into them). The
 * tally tables (ARCHITECTURE.md §6.2) join the same schema.
 *
 * {@link BackendStore} has one implementation (`store-sql.ts`) over one SQLite
 * schema (`migrations/*.sql`); what a runtime supplies is a {@link SqlDriver} —
 * `store-node.ts` (node:sqlite, local process) or `store-libsql.ts` (Turso).
 * That is the "thin swappable storage adapter" of §3. Every method is async
 * because libSQL is; the node driver wraps its synchronous calls.
 */

import type {
  SurveyFinalState,
  SurveyListCounts,
  SurveyListFilter,
} from "cardano-tessera-client";
import type { ResponseCursor } from "cardano-tessera-core";
import type { ResolvedNativeScript } from "cardano-tessera-koios";
import type { ChainTip, GovLink, GovLinkDoc } from "cip-179/domain";

import type { Misses } from "./backoff";
import type { ChangesCursor } from "./changes";

/** One SQL statement (SQLite dialect) and its positional bindings. */
export interface SqlQuery {
  readonly sql: string;
  readonly params: unknown[];
}

/**
 * Everything a runtime has to provide for {@link BackendStore} to work: run
 * SQL, and group statements so a multi-statement operation is one transaction
 * (and, on a remote database, one round trip).
 *
 * Reads and writes are separate methods because that is what the two runtimes
 * offer: `node:sqlite` returns rows from `all()` and change counts from `run()`
 * and cannot return both for one statement.
 */
export interface SqlDriver {
  /** One query's rows. */
  all<T>(query: SqlQuery): Promise<T[]>;
  /** Several reads together; rows per query, in argument order. */
  batchAll<T>(queries: readonly SqlQuery[]): Promise<T[][]>;
  /** Several writes as one transaction; rows changed per query, in order. */
  batchWrite(queries: readonly SqlQuery[]): Promise<number[]>;
  close(): void;
}

/**
 * One response's validation result (TALLY-SPEC.md §3), persisted so each
 * (tx, response) is checked once, not per refresh. `blockIndex`/`proofOk` are
 * `null` when their enrichment fetch failed — the row is then incomplete and
 * retried on a later refresh.
 */
export interface ValidatedResponseRow {
  readonly txHash: string;
  readonly responseIndex: number;
  /** Target survey ("<txHex>:<index>"). */
  readonly surveyKey: string;
  /** Claimed CIP-179 role. */
  readonly role: number;
  /** Responder identity ("key:<hex>" | "script:<hex>"). */
  readonly credential: string;
  readonly slot: number;
  /** Authoritative epoch of the response tx (rule 1 input, stored raw). */
  readonly epochNo: number;
  /** `tx_block_index` (same-slot ordering), or null = retry. */
  readonly blockIndex: number | null;
  /** Rule 2 (mechanism A/B credential proof), or null = retry. */
  readonly proofOk: boolean | null;
  /**
   * Canonical cursor for the epoch-aligned governance-action set this row's
   * `proofOk` was evaluated against: the sorted, comma-joined action ids (bech32
   * CIP-129 `gov_action1…`), or null for a standalone survey. A single linking
   * action stores just that id (the common case). Persisted so the verdict can
   * be re-evaluated when a survey's link set changes: anchors resolve a few per
   * refresh, so a link appears the pass its document is first read. Meaningful
   * only when `proofOk` is non-null.
   */
  readonly linkedActionId: string | null;
  /** Full codec validation against the on-chain definition. */
  readonly wellFormed: boolean;
  /** Unix seconds of the (latest) validation attempt. */
  readonly checkedAt: number;
  /**
   * Non-null while the verdict is parked: `proofOk` false because the
   * responder's native script was not found by hash in all the lookups its
   * survey's open window allows (the misses they counted), owed one more
   * once the survey's `end_epoch` is final. Null otherwise.
   */
  readonly scriptLookups: number | null;
}

/** Identity of a validated row: "<txHash>:<responseIndex>". */
export function validationKey(txHash: string, responseIndex: number): string {
  return `${txHash}:${responseIndex}`;
}

/**
 * One credential's snapshotted weight at an epoch (§6.2) — written only once
 * fetched, so existing rows are exactly the finalization resume cursor.
 */
export interface WeightRow {
  readonly epoch: number;
  readonly role: number;
  /** "key:<hex>" | "script:<hex>". */
  readonly credential: string;
  /** Lovelace as a decimal string ("1" per Keyholder responder). */
  readonly weight: string;
  readonly registered: boolean;
  readonly fetchedAt: number;
}

/**
 * One sealed response's reveal outcome (§6.2) — written as each ciphertext is
 * decrypted, so existing rows are exactly the reveal resume cursor.
 */
export interface SealedRevealRow {
  readonly txHash: string;
  readonly responseIndex: number;
  /**
   * Wire JSON (`toJsonSafe`) of the decrypted `SurveyResponse`, or null when the
   * ciphertext did not decrypt or did not decode. Both outcomes are final: the
   * beacon is immutable, so a re-attempt can only reach the same one.
   */
  readonly response: string | null;
}

/** One finalized survey's immutable artifact row. */
export interface ArtifactRow {
  readonly surveyKey: string;
  readonly endEpoch: number;
  readonly artifactHash: string;
  /** Exact JSON text of `{tally, provenance}` — served verbatim. */
  readonly artifact: string;
  readonly createdAt: number;
}

/**
 * The finalizer's decisions per survey key — the wire `SurveyFinalState` read
 * back from durable ground truth: `tally_artifact` for the two artifact-backed
 * states, `untalliable_survey` for the verdicts that never produce one. Feeds
 * the list payload's `finalState` overlay and the `cancelled` flag it implies.
 * Mutable on purpose: `finalizeClosedSurveys` folds its emissions into the map
 * it returns.
 */
export type FinalStates = Map<string, SurveyFinalState>;

/** One survey's decision as `markFinalStates` stamps it onto its row. */
export interface FinalStateEntry {
  readonly surveyKey: string;
  readonly state: SurveyFinalState["state"];
  /** The emitted artifact's content hash; null for `untalliable`. */
  readonly artifactHash: string | null;
}

export const finalStateEntries = (states: FinalStates): FinalStateEntry[] =>
  [...states].map(([surveyKey, s]) => ({
    surveyKey,
    state: s.state,
    artifactHash: "artifactHash" in s ? s.artifactHash : null,
  }));

/**
 * The inverse of {@link finalStateEntries}: a row's two columns back to the
 * wire `SurveyFinalState`, or null while undecided. An artifact-backed state
 * without its hash is a row `markFinalStates` never writes, so it is an
 * invariant failure rather than a third shape.
 */
export const rowFinalState = (
  row: Pick<SurveyIndexRow, "surveyKey" | "finalState" | "artifactHash">,
): SurveyFinalState | null => {
  if (row.finalState === null) return null;
  if (row.finalState === "untalliable") return { state: "untalliable" };
  if (row.artifactHash === null)
    throw new Error(
      `${row.surveyKey}: final state ${row.finalState} without an artifact hash`,
    );
  return { state: row.finalState, artifactHash: row.artifactHash };
};

/** See {@link TallyStore.revalidationInputs}. */
export interface RevalidationInputs {
  readonly cursors: ValidatedLinkCursor[];
  readonly retrySurveys: string[];
}

/**
 * One survey's stored link-set cursor, as pinned by a completed bindable-role
 * verdict: the survey may carry several distinct cursors when its verdicts
 * were completed under different link sets.
 */
export interface ValidatedLinkCursor {
  readonly surveyKey: string;
  readonly linkedActionId: string | null;
}

/**
 * What a stored verdict was decided against, so a refresh can tell whether it
 * still holds: whether it is complete (both `blockIndex` and `proofOk`
 * present), the canonical epoch-aligned link set (`linkedActionId`), the
 * chain position the response occupied when it was judged, and the native
 * script lookups that found nothing so far.
 */
export interface StoredValidation {
  readonly complete: boolean;
  readonly linkedActionId: string | null;
  readonly slot: number;
  readonly epochNo: number;
  readonly scriptLookups: number | null;
}

/** Tally persistence (ARCHITECTURE.md §6.2), same database. */
export interface TallyStore {
  /**
   * The given transactions' stored verdicts, keyed by {@link validationKey}.
   * A refresh skips a complete one unless what it was decided against has
   * moved since. Keyed by transaction so validation reads only the verdicts
   * of the responses in front of it — never a whole survey's, however many
   * it has.
   */
  storedValidationsForTxs(
    txHashes: readonly string[],
  ): Promise<Map<string, StoredValidation>>;
  /**
   * What decides which stored verdicts get another look, in one round trip:
   * the distinct link-set cursors pinned by completed bindable-role verdicts of
   * the surveys ending at or after `finalizationFloor` (a survey below it
   * finalized against a link set that had already settled, so no verdict down
   * there can be re-evaluated, and the read stays bounded by the undecided
   * surveys rather than by history), and the surveys with at least one verdict
   * still awaiting an enrichment retry, or parked on a native script while
   * their `end_epoch` is at or below `finalThroughEpoch`, whose stored
   * responses re-enter validation even when the scan's input no longer
   * carries them.
   */
  revalidationInputs(
    finalizationFloor: number,
    finalThroughEpoch: number,
  ): Promise<RevalidationInputs>;
  upsertValidatedResponses(
    rows: readonly ValidatedResponseRow[],
  ): Promise<void>;
  /**
   * The survey's verdict rows, or only those recorded for `txHashes` when given
   * — the bundle route narrows to the page it is serving, so its verdict read
   * is bounded by the page and not by the survey's participation.
   */
  validatedForSurvey(
    surveyKey: string,
    txHashes?: readonly string[],
  ): Promise<ValidatedResponseRow[]>;
  /**
   * The `(role, credential)` key of each of the given surveys' *refuted*
   * responses — one entry per refuted row, so the list's length is also the
   * projection's staleness stamp. A refuted credential proof is the only
   * verdict an audited per-role count reacts to (a pending one counts, and so
   * does a proven one), and the count drops a key only when every countable
   * response bearing it was refuted, so the identity is what the correction
   * needs. Read from the partial index over refuted rows, so it costs what the
   * refutations are rather than what participation is.
   */
  refutedIdentities(
    surveyKeys: readonly string[],
  ): Promise<Map<string, RefutedResponse[]>>;
  /**
   * Prune validated rows — and any reveal outcome recorded for them — by
   * (txHash, responseIndex). Used at finalization when a counted response has
   * vanished from a *complete* snapshot (reorged out): the scan floor means it
   * can't age back in and the row is never otherwise pruned, so leaving it would
   * postpone the survey forever. If the tx later re-appears it is simply
   * re-validated and re-revealed.
   */
  deleteValidatedResponses(
    keys: readonly { txHash: string; responseIndex: number }[],
  ): Promise<void>;

  /**
   * Reveal outcomes recorded for one survey's responses, keyed by
   * {@link validationKey}. Presence is "already attempted"; the value is the
   * decrypted response's wire JSON, or null for an undecryptable ciphertext.
   */
  sealedReveals(surveyKey: string): Promise<Map<string, string | null>>;
  /**
   * Insert-or-ignore: a reveal outcome is written once and never revised. It is
   * derived from an immutable beacon and an immutable ciphertext, and an
   * artifact may already have been emitted from it.
   */
  putSealedReveals(rows: readonly SealedRevealRow[]): Promise<void>;

  /** All snapshotted weights for one (epoch, role). */
  weightRows(epoch: number, role: number): Promise<WeightRow[]>;
  /**
   * Insert-or-ignore: a snapshotted weight is written once and never revised.
   * An artifact may already have been emitted from it, and a later re-read of
   * the same past epoch can only reintroduce the possibility of disagreement.
   */
  insertWeightRows(rows: readonly WeightRow[]): Promise<void>;
  /** The (epoch, role) electorate total (decimal string), or null = not yet. */
  epochTotal(epoch: number, role: number): Promise<string | null>;
  putEpochTotal(
    epoch: number,
    role: number,
    total: string,
    endpoint: string,
    fetchedAt: number,
  ): Promise<void>;

  artifactBySurvey(surveyKey: string): Promise<ArtifactRow | null>;
  artifactByHash(artifactHash: string): Promise<ArtifactRow | null>;
  /** Insert-or-ignore: an artifact, once written, is immutable. */
  putArtifact(row: ArtifactRow): Promise<void>;
  /**
   * Persist untalliable verdicts — the finalizer's "no artifact, ever"
   * decisions, which have no artifact row to survive in. Insert-or-ignore: an
   * independent pass re-reaching the verdict is the normal path after a floor
   * reset.
   */
  putUntalliable(
    surveyKeys: readonly string[],
    decidedAt: number,
  ): Promise<void>;
  /**
   * Bank the finalization floor (read back by {@link SnapshotStore.scanState}).
   * Only a complete, caught-up pass computes one: while the scan is still
   * integrating, a survey below the floor may not have all its responses yet.
   */
  putFinalizationFloor(endEpoch: number): Promise<void>;
}

/**
 * Fetch-once caches behind the snapshot scan (they back `cardano-tessera-koios`'s
 * `ScanCache`). The first two are keyed by tx hash, which content-addresses
 * what they hold, so every `put` is insert-or-ignore and no row is ever
 * rewritten.
 *
 * Metadata is the scan's resume state: membership in a snapshot is decided by
 * each run's fresh label-index scan, never by the cache, and a refresh cut
 * short (the platform's time limit) keeps the batches it fetched, so repeated
 * over-budget runs converge instead of re-fetching forever.
 *
 * Proof CBOR is the credential-proof evidence behind every owner-proof and
 * response proof. It is *pruned* — its rows are large and a survey's proof
 * stops being read once its artifact is frozen (see `proofCache.ts`). So are
 * the by-hash script lookups beside it, keyed by script hash; a lookup that
 * found none is the one row here that is rewritten.
 */
export interface ScanCacheStore {
  /** Cached metadata JSON for the cached subset of the requested hashes. */
  cachedTxMetadata(txHashes: readonly string[]): Promise<Map<string, unknown>>;
  /** Persist fetched metadata (insert-or-ignore; values are JSON-safe). */
  putTxMetadata(entries: ReadonlyMap<string, unknown>): Promise<void>;
  /** Cached tx CBOR for the cached subset of the requested hashes. */
  cachedTxProofCbor(txHashes: readonly string[]): Promise<Map<string, string>>;
  /** Persist fetched tx CBOR (insert-or-ignore). */
  putTxProofCbor(entries: ReadonlyMap<string, string>): Promise<void>;
  /**
   * The banked tx hashes no live survey bears on — the prune's drop set. A
   * survey is live while it ends at or after `minEndEpoch` and has no
   * artifact; a hash is claimed by being a live survey's definition, one of
   * its responses or one of its cancellations. Decided in the database, one
   * seek per banked hash against each of the three tables, so the cost is
   * the cache's size plus the live set's, never the archive's.
   */
  unclaimedTxProofHashes(minEndEpoch: number): Promise<readonly string[]>;
  /** Drop cached CBOR no live survey bears on any more. */
  deleteTxProofCbor(txHashes: readonly string[]): Promise<void>;
  /** Banked by-hash script lookups for the banked subset of `scriptHashes`. */
  cachedScriptLookups(
    scriptHashes: readonly string[],
  ): Promise<Map<string, BankedScriptLookup>>;
  /**
   * Bank the scripts found, and a lookup that found none for each of
   * `missed`, both as of `at` (unix seconds). A found row is never rewritten.
   */
  putScriptLookups(
    found: ReadonlyMap<string, ResolvedNativeScript>,
    missed: readonly string[],
    at: number,
  ): Promise<void>;
  /**
   * The banked script hashes no live survey names, as its owner or as a
   * response's credential — the prune's drop set; live as in
   * {@link unclaimedTxProofHashes}.
   */
  unclaimedScriptHashes(minEndEpoch: number): Promise<readonly string[]>;
  deleteScriptLookups(scriptHashes: readonly string[]): Promise<void>;
}

/** A banked by-hash lookup of a native script (see `scriptLookups.ts`). */
export type BankedScriptLookup =
  { readonly found: ResolvedNativeScript } | Misses;

/** One expiration epoch whose governance-link set is final. */
export interface SettledGovEpoch {
  /** Koios `expiration` = the linked survey's `end_epoch` + 1. */
  readonly expiration: number;
  /** Every link the actions expiring at this epoch carry. */
  readonly links: readonly GovLink[];
  /**
   * Action ids whose anchor was still unresolved when patience ran out. They
   * are settled as "not a link" — the only alternative is waiting forever on a
   * dead anchor — and kept so that verdict stays auditable.
   */
  readonly gaveUp: readonly string[];
  readonly settledAt: number;
}

/**
 * Governance-link resolution state (ARCHITECTURE.md §5.2): the per-anchor bank
 * and the per-epoch settlement memo. Both are rebuildable cache — wiping them
 * costs a re-scan, a re-fetch and a re-settle, never a wrong answer.
 *
 * The bank is keyed by anchor hash because that is what the classification
 * actually depends on: anchored content is hash-fixed, so a document verified
 * against its on-chain hash classifies the same way forever, whichever action
 * points at it. A verified *non*-link is banked too (a null doc) — it is just
 * as final as a link, and re-fetching it would be the same work for the same
 * answer.
 *
 * Settling an epoch is what keeps the scan O(active surveys): a settled epoch
 * leaves the query filter for good, its bank rows are pruned with it, and the
 * settlement floor rises past it so no later pass reads it back out.
 */
export interface GovLinkStore {
  /** Banked classifications for the cached subset of the requested hashes. */
  cachedGovAnchors(
    hashes: readonly string[],
  ): Promise<Map<string, GovLinkDoc | null>>;
  /**
   * Bank verified classifications (insert-or-ignore: a row is terminal), and
   * drop the misses of the anchors they resolve.
   */
  putGovAnchors(entries: ReadonlyMap<string, GovLinkDoc | null>): Promise<void>;
  /** The failed fetches banked for the unresolved subset of the requested hashes. */
  govAnchorMisses(hashes: readonly string[]): Promise<Map<string, Misses>>;
  /** Bank one more failed fetch of each of `hashes`, as of `at` (unix seconds). */
  putGovAnchorMisses(hashes: readonly string[], at: number): Promise<void>;
  /** Drop banked anchors, and their misses, no unsettled epoch needs any more. */
  deleteGovAnchors(hashes: readonly string[]): Promise<void>;
  /** The settled epochs among `expirations` (absent = still unsettled). */
  settledGovEpochs(
    expirations: readonly number[],
  ): Promise<Map<number, SettledGovEpoch>>;
  /** Record an epoch as settled (insert-or-ignore: settlement is once and final). */
  putSettledGovEpoch(row: SettledGovEpoch): Promise<void>;
  /**
   * Bank the settlement floor (read back by {@link SnapshotStore.scanState}).
   * Written only once the refresh that computed it has reconciled its rows: a
   * floor that ran ahead of the rows would freeze a survey's links at whatever
   * its row happened to hold.
   */
  putSettlementFloor(expiration: number): Promise<void>;
  /**
   * Bank the latest epoch whose end is final (read back by
   * {@link SnapshotStore.scanState}), so no later refresh asks the chain
   * about it again.
   */
  putFinalThroughEpoch(epoch: number): Promise<void>;
}

/** A `gov_epoch` row as stored: both collections arrive as JSON text. */
export interface DbGovEpochRow {
  readonly expiration: number;
  readonly links: string;
  readonly gaveUp: string;
  readonly settledAt: number;
}

export const govEpochFromDb = (r: DbGovEpochRow): SettledGovEpoch => ({
  expiration: r.expiration,
  links: JSON.parse(r.links) as GovLink[],
  gaveUp: JSON.parse(r.gaveUp) as string[],
  settledAt: r.settledAt,
});

/**
 * One refresh run's operational stats (`refresh_run`) — what the health
 * endpoint reports. `surveys`/`responses`/`payloadBytes` describe what the
 * run's segment integrated, not the whole corpus (counting the corpus per
 * refresh is exactly the cost the windowed scan removes). Failed runs carry
 * `ok: false` plus the error text; their
 * `incomplete`/`surveys`/`responses`/`payloadBytes` are 0 (nothing was stored).
 */
export interface RefreshRunRow {
  /** Unix seconds when the run started (primary key; latest-wins on collision). */
  readonly startedAt: number;
  readonly durationMs: number;
  /**
   * CPU time the process spent during the run. A process that also serves
   * counts its requests too; a refresh function has nothing else to count.
   */
  readonly cpuMs: number;
  /**
   * Driver calls the store made during the run, each one round trip on a
   * remote database: with the upstream requests, what sets its wall time.
   * Counted on the store, so in a process that also serves it includes
   * the requests served meanwhile.
   */
  readonly dbRoundTrips: number;
  /** Every upstream HTTP request the run issued, whatever the host. */
  readonly upstreamRequests: number;
  /**
   * The Koios share of {@link upstreamRequests}. Koios meters a daily quota,
   * tracked in `upstream_tally`; per run, this says whether paging or anchor
   * fetches spent the run's requests.
   */
  readonly koiosCalls: number;
  readonly ok: boolean;
  /** Failure message when `ok` is false, else null. */
  readonly error: string | null;
  /**
   * No governance-links failure was observed in this run. False means the scan
   * came back unusable, so the published snapshot carries the *previous* run's
   * links and no artifact was minted — a state the run's own `ok` can't show.
   */
  readonly govLinksOk: boolean;
  /**
   * The stored snapshot's `incomplete` flag: a record the listing promised
   * never arrived, or the walker is still catching up to the tip. Either way
   * nothing finalized this run.
   */
  readonly incomplete: boolean;
  readonly surveys: number;
  readonly responses: number;
  /** Wire JSON across the rows this run upserted — the growth metric. */
  readonly payloadBytes: number;
  /**
   * Validated rows still awaiting an enrichment retry when the run recorded
   * itself — what `/api/health` serves without re-counting the table.
   */
  readonly validationBacklog: number;
}

/** What a run reports about itself; the store banks the backlog. */
export type RefreshRunInput = Omit<RefreshRunRow, "validationBacklog">;

/** Keep operational history — refresh runs and tally buckets — this long. */
export const OPERATIONAL_RETENTION_SECONDS = 7 * 86_400;

/** Outcomes and cost over a window of refresh runs. */
export interface RefreshTotals {
  readonly runs: number;
  readonly failures: number;
  /** The slowest run's wall time, 0 without runs. */
  readonly maxRunMs: number;
  readonly refreshMs: number;
  readonly refreshCpuMs: number;
}

/**
 * Which budget an upstream request was spent from. The three are metered
 * separately because they are three quotas: the operator's Koios account, the
 * segregated comfort account behind `/api/tx_status` (review finding 15), and
 * whatever hosts serve governance anchor documents.
 */
export type UpstreamKind = "koios" | "koios-passthrough" | "anchor";

export const UPSTREAM_KINDS: readonly UpstreamKind[] = [
  "koios",
  "koios-passthrough",
  "anchor",
];

/** Calls to add to the tally; an absent kind adds nothing. */
export type UpstreamCalls = Readonly<Partial<Record<UpstreamKind, number>>>;

/** Calls per kind over some window; every kind present, zero when unspent. */
export type UpstreamTotals = Readonly<Record<UpstreamKind, number>>;

/**
 * Width of one `upstream_tally` bucket, seconds. Bucketing doesn't change how
 * many writes the tally costs (one upsert per call either way), so this is only
 * about how sharply the 24 h window can start and end.
 */
export const TALLY_BUCKET_SECONDS = 300;

export const tallyBucket = (nowSec: number): number =>
  nowSec - (nowSec % TALLY_BUCKET_SECONDS);

/** A fresh per-kind counter. Every kind present, so a reader never sees a hole. */
export const zeroUpstream = (): Record<UpstreamKind, number> => ({
  koios: 0,
  "koios-passthrough": 0,
  anchor: 0,
});

export const upstreamTotalsFrom = (
  rows: Iterable<{ readonly kind: string; readonly calls: number }>,
): UpstreamTotals => {
  const totals = zeroUpstream();
  for (const { kind, calls } of rows) {
    if (kind in totals) totals[kind as UpstreamKind] += calls;
  }
  return totals;
};

/** Every kind together. */
export const sumUpstream = (totals: UpstreamTotals): number =>
  UPSTREAM_KINDS.reduce((n, kind) => n + totals[kind], 0);

/** Operational-metrics persistence behind `/api/health` (health footer). */
export interface HealthStore {
  /**
   * Record one run (latest-wins on a same-second collision) and prune rows
   * older than {@link OPERATIONAL_RETENTION_SECONDS} before it. The
   * validation backlog is counted in the same statement, so the row banks the
   * table's state at the instant it was written.
   */
  putRefreshRun(row: RefreshRunInput): Promise<void>;
  /** The most recent run, or null before the first one. */
  lastRefreshRun(): Promise<RefreshRunRow | null>;
  /** Aggregates over runs with `startedAt >= sinceUnix`. */
  refreshTotalsSince(sinceUnix: number): Promise<RefreshTotals>;
  /**
   * Add `calls` to the bucket containing `nowSec`. The serving path calls this
   * once per request that reached upstream, so it stays a single write and
   * never prunes.
   */
  addUpstreamCalls(nowSec: number, calls: UpstreamCalls): Promise<void>;
  /** Per-kind totals over buckets at or after `sinceUnix`. */
  upstreamTotalsSince(sinceUnix: number): Promise<UpstreamTotals>;
  /**
   * Drop the metering buckets before `beforeUnix`. The refresh's job, not
   * serving's: the serving path adds to the tally on requests that must stay
   * one write.
   */
  pruneUpstreamTally(beforeUnix: number): Promise<void>;
  /**
   * Driver calls since the store opened; a run reads its own as a
   * difference.
   */
  roundTrips(): number;
}

/**
 * How long a run holds its lease. Correctness needs only that this exceeds a
 * real run's duration (seconds); the remaining margin is what it costs to
 * recover from a run killed mid-flight, which never releases — runs then
 * pause until it expires.
 */
export const LEASE_SECONDS = 600;

/**
 * The scheduled jobs, each run by at most one process at a time. Neither
 * runtime serializes its own scheduler. Concurrent refreshes are worse than
 * wasteful: the slower one finishes last and writes its older scan over the
 * newer snapshot, stamped with the newer `fetchedAt`. Concurrent moderation
 * runs would classify, and pay for, the same items twice.
 */
export type LeaseName = "refresh" | "moderation";

export interface LeaseStore {
  /**
   * Hold the lease until `nowSec + ttlSeconds`, returning an opaque token, or
   * null if another run holds an unexpired one. Exactly one of two racing
   * callers gets a token.
   */
  acquireLease(
    name: LeaseName,
    nowSec: number,
    ttlSeconds: number,
  ): Promise<string | null>;
  /** Give up a lease. A token that no longer holds it is a no-op. */
  releaseLease(name: LeaseName, token: string): Promise<void>;
}

/**
 * One materialized row of the paged Explore list (`survey_index`), written by
 * the refresh from the aggregated snapshot. The `record`/`cancellations`/
 * `govLinks` columns hold each survey's slice of the wire payload as JSON
 * text, so a page body is assembled by parse-and-concatenate. The flag
 * columns mirror the shared pagination semantics in `cardano-tessera-core`'s
 * `page.ts` (`pageSurveyList` is the executable spec the SQL follows).
 */
export interface SurveyIndexRow {
  /** "<txHex>:<index>". */
  readonly surveyKey: string;
  readonly slot: number;
  readonly endEpoch: number;
  readonly sealed: boolean;
  /** Owner-verified cancellation, including the finalized-artifact overlay. */
  readonly cancelled: boolean;
  /** Has an epoch-aligned (verified) governance link. */
  readonly govLinked: boolean;
  /** Spec-valid enough to tally; an untalliable survey is never open. */
  readonly talliable: boolean;
  /** `credentialKey` of the definition's owner (the `mine` filter's key). */
  readonly owner: string;
  /** Lowercased searchable on-chain text. */
  readonly haystack: string;
  /** Wire JSON of the `SurveyRecord`. */
  readonly record: string;
  /** Wire JSON of the `CancellationRecord[]` targeting this survey. */
  readonly cancellations: string;
  /** Wire JSON of the `GovLink[]` naming this survey (aligned or not). */
  readonly govLinks: string;
  readonly responseCount: number;
  /** Wire JSON of {@link import("./materialize").SurveyCounts.countedByRole}. */
  readonly countedByRole: string;
  /** {@link import("./materialize").SurveyCounts.refuted} — the staleness stamp. */
  readonly refutedCount: number;
  /** The finalizer's decision, or null while undecided. */
  readonly finalState: SurveyFinalState["state"] | null;
  /** The emitted artifact's content hash; null unless `finalState` names one. */
  readonly artifactHash: string | null;
}

/**
 * One on-chain response, materialized for serving. The `record` column holds
 * the wire JSON of the `ResponseRecord`, so a bundle body is assembled by
 * parse-and-concatenate; the other columns are what the queries over this
 * table select on — a survey's responses, a credential's answered surveys,
 * and the (role, credential) identity key a survey's responder count is a
 * distinct count of.
 */
export interface ResponseRow {
  readonly txHash: string;
  /** Position within the carrying payload's `responses` array. */
  readonly responseIndex: number;
  /** Target survey ("<txHex>:<index>"). */
  readonly surveyKey: string;
  /** Claimed CIP-179 role. */
  readonly role: number;
  /** Responder identity ("key:<hex>" | "script:<hex>"). */
  readonly credential: string;
  readonly slot: number;
  /** {@link import("./materialize").responseCountable} against its survey. */
  readonly countable: boolean;
  /** Wire JSON of the `ResponseRecord`. */
  readonly record: string;
}

/** A stored response's coordinates and identity, without its record. */
export type StoredResponse = Omit<ResponseRow, "record">;

/** See {@link SnapshotStore.sweepInputs}. */
export interface SweepInputs {
  /** The window's stored survey keys — a rollback is one the segment omits. */
  readonly surveys: string[];
  readonly responses: StoredResponse[];
  readonly cancellations: CancellationRow[];
  readonly govLinks: Map<string, GovLink[]>;
  readonly staleCancelled: string[];
  readonly staleRefuted: string[];
}

/** See {@link SnapshotStore.touchedRows}. */
export interface TouchedRows {
  readonly surveys: SurveyIndexRow[];
  readonly cancellations: CancellationRow[];
  readonly banks: Map<string, ResponseCountBank>;
  readonly finalStates: FinalStates;
}

/**
 * A response's identity key and chain position, without its record — what a
 * responder count reads. `role` and `credential` together are the key CIP-179
 * counts at most one response per; `slot` is where the row sits relative to a
 * survey's banked settled count; the transaction identity tells one row from
 * another sharing that key, which is what a per-response proof verdict needs.
 */
export interface ResponseIdentity {
  readonly txHash: string;
  readonly responseIndex: number;
  readonly surveyKey: string;
  readonly role: number;
  readonly credential: string;
  readonly slot: number;
  /** {@link ResponseRow.countable} — the audited count's row filter. */
  readonly countable: boolean;
}

/** One refuted response: which row it is, and the identity key it bears. */
export interface RefutedResponse {
  readonly txHash: string;
  readonly responseIndex: number;
  readonly role: number;
  readonly credential: string;
}

/**
 * What a survey's settled rows say about one identity key — the two bits the
 * count arithmetic needs below a bank's slot.
 */
export interface SettledIdentity {
  /** A countable row bears this key: it is already in the banked per-role count. */
  readonly countable: boolean;
  /** A countable row bears it whose proof was not refuted: the key still counts. */
  readonly counted: boolean;
}

/** The (role, credential) identity key as one string: "<role>|<credential>". */
export const responseIdentityKey = (role: number, credential: string): string =>
  `${role}|${credential}`;

/**
 * A survey's banked settled responder counts over its response rows with slot
 * below `belowSlot`: `settledCount` distinct (role, credential) keys, and
 * `settledByRole` the same count per role over the *countable* rows alone.
 * Frozen because those rows lie below the settlement window and cannot move;
 * usable by an integration only when every response row it may add, replace or
 * delete lies at or above `belowSlot`.
 *
 * `settledByRole` is deliberately refutation-blind — countability is immutable,
 * a proof verdict is not, and a bank that moved with verdicts would be thrown
 * away by every refutation. The refuted keys are subtracted at projection
 * instead, at one probe each.
 */
export interface ResponseCountBank {
  readonly surveyKey: string;
  readonly settledCount: number;
  readonly settledByRole: Record<string, number>;
  readonly belowSlot: number;
}

/**
 * One on-chain cancellation, as a slot-addressed row — what the segment sweep
 * detects rollbacks against. The `record` column holds the wire JSON of the
 * `CancellationRecord` (owner-proof evidence included when it was attached);
 * the per-survey `cancellations` projection on {@link SurveyIndexRow} is
 * rebuilt from these rows whenever the survey is touched.
 */
export interface CancellationRow {
  readonly txHash: string;
  /** Target survey ("<txHex>:<index>"). */
  readonly surveyKey: string;
  readonly slot: number;
  /** Wire JSON of the `CancellationRecord`. */
  readonly record: string;
}

/**
 * One survey's serving slice, as stored: wire JSON text throughout, so the
 * bundle body is assembled by parse-and-concatenate.
 */
export interface SurveyBundleRows {
  /** Wire JSON of the `SurveyRecord`. */
  readonly record: string;
  /** Wire JSON of the `CancellationRecord[]` targeting it. */
  readonly cancellations: string;
  /**
   * One page of the responses targeting it, in storage order (slot, carrying
   * transaction, index within it) — coordinates included, because the page's
   * last row is the next cursor.
   */
  readonly responses: ResponseRow[];
  /** Wire JSON of the `GovLink[]` discovered for it, `"[]"` when none. */
  readonly govLinks: string;
}

/** The page-independent envelope stored alongside the materialized rows. */
export interface SnapshotMeta {
  /** Wire JSON of the snapshot's `ChainTip`. */
  readonly tip: string;
  readonly incomplete: boolean;
  /**
   * Unix seconds when the producing scan started — the instant {@link tip} was
   * read, so the envelope describes one point in time rather than straddling
   * the run. Versions every snapshot-derived route's ETag; the refresh lease
   * serializes runs, so successive snapshots always carry distinct values.
   */
  readonly fetchedAt: number;
  /**
   * Wire JSON of the banked {@link BankedListCounts}, or null when unknown
   * (stored before the counts existed) — the list route then falls back to
   * the live aggregate until the next refresh publishes.
   */
  readonly listCounts: string | null;
  /**
   * Wire JSON of the `Settling` the refresh read: the epoch before the tip's
   * while its end is short of `k` blocks deep. Null once it is final, and when
   * the depth could not be read.
   */
  readonly settling: string | null;
  /** Wire JSON of the published {@link Hidden}. */
  readonly hidden: string;
  /** The `hide_log` position {@link hidden} was read at; 0 before any decision. */
  readonly hideSeq: number;
}

/** What a decision in `hide_log` can withhold from this website. */
export type HideKind = "survey" | "response" | "govAction";

/**
 * The keys withheld, by kind, each list sorted: survey keys, response keys
 * ("<txHash>:<responseIndex>") and governance action ids.
 */
export type Hidden = Readonly<Record<HideKind, readonly string[]>>;

export const NOTHING_HIDDEN: Hidden = {
  survey: [],
  response: [],
  govAction: [],
};

/** The hide state a stored envelope published. */
export const snapshotHidden = (meta: SnapshotMeta): Hidden =>
  JSON.parse(meta.hidden) as Hidden;

/** One decision, as the `hide` script or the classifier appends it. */
export interface HideDecision {
  readonly kind: HideKind;
  readonly key: string;
  readonly action: "hide" | "unhide";
  readonly caseId: string;
  /** Unix seconds. */
  readonly at: number;
  /** An operator's decision on a key stands: the classifier never adds to it. */
  readonly decidedBy: "operator" | "classifier";
}

/** A decision as logged, with its position. */
export interface HideLogRow extends HideDecision {
  readonly seq: number;
}

/** The decision log, which a refresh publishes and serving never reads. */
export interface HideStore {
  appendHideDecision(decision: HideDecision): Promise<void>;
  /** The whole log, oldest first — the script's `list`. */
  hideLog(): Promise<HideLogRow[]>;
  /** The log's latest position, 0 when empty: a quiet refresh's only read. */
  hideLogSeq(): Promise<number>;
  /** The keys whose latest decision is `hide`, and the position read at. */
  hideState(): Promise<{ readonly seq: number; readonly hidden: Hidden }>;
  /**
   * Stamps a published change for the change selection: tombstones newly
   * hidden surveys, restamps shown ones and those linking a changed action.
   */
  stampHideChange(
    generation: number,
    change: {
      readonly hiddenSurveys: readonly string[];
      readonly shownSurveys: readonly string[];
      readonly govActions: readonly string[];
    },
  ): Promise<void>;
}

/** What the classifier judges: every survey and response, not action titles. */
export type ModerationKind = Exclude<HideKind, "govAction">;

/** A classifier as its verdicts name it; another pair classifies everything again. */
export interface Classifier {
  /** With the policy version. */
  readonly provider: string;
  readonly model: string;
}

export type VerdictContext = "complete" | "fallback" | "recovered";

/** One verdict, written as it arrives. */
export interface ModerationVerdictRow extends Classifier {
  /** Generated: an automated hide's case id. */
  readonly id: string;
  readonly kind: ModerationKind;
  readonly key: string;
  /** JSON category → score; null when the item has no free text, so nothing was sent. */
  readonly scores: string | null;
  readonly top: number;
  /** In force when it was scored. */
  readonly threshold: number;
  /** US dollars, when the provider bills. */
  readonly cost: number | null;
  /** Unix seconds. */
  readonly at: number;
}

/** A failed attempt, banked on the backoff of `backoff.ts`. */
export interface ModerationMiss extends Misses {
  readonly kind: ModerationKind | "document";
  readonly key: string;
  /** When it is tried again. */
  readonly retryAt: number;
  readonly error: string;
}

/** A survey awaiting a verdict. */
export interface SurveyToClassify {
  readonly fallbackId: string | null;
  readonly key: string;
  /** Wire JSON of the `SurveyRecord`. */
  readonly record: string;
  /** The banked content-anchor document's JSON, or null before one is. */
  readonly document: string | null;
  /** Failed attempts so far. */
  readonly misses: number;
}

/** A public response or a sealed response whose reveal is available. */
export interface ResponseToClassify {
  readonly fallbackId: string | null;
  readonly key: string;
  /** Wire JSON of the `ResponseRecord`. */
  readonly record: string;
  /**
   * For a sealed response, the decrypted response's wire JSON, or null when
   * it did not decrypt; null for a public one.
   */
  readonly revealed: string | null;
  readonly survey: string;
  readonly document: string | null;
  readonly misses: number;
}

/** Automated moderation's state, written only by its own pass. */
export interface ModerationStore {
  /** Unclassified surveys, no miss or one due at `nowSec`, oldest first. */
  surveysToClassify(
    classifier: Classifier,
    nowSec: number,
    limit: number,
  ): Promise<SurveyToClassify[]>;
  /** The same for responses. */
  responsesToClassify(
    classifier: Classifier,
    nowSec: number,
    limit: number,
  ): Promise<ResponseToClassify[]>;
  documentsToFetch(
    nowSec: number,
    limit: number,
  ): Promise<Pick<SurveyToClassify, "key" | "record" | "misses">[]>;
  /** Identical rendered text under the recovered document needs no second call. */
  confirmFallback(id: string): Promise<void>;
  /** Banks a verified document; one already banked is kept. */
  putSurveyContent(surveyKey: string, document: string): Promise<void>;
  /** Writes the verdict and any visibility change atomically. Returns true for a new hide. */
  putVerdict(
    verdict: ModerationVerdictRow,
    hide: boolean,
    context?: VerdictContext,
  ): Promise<boolean>;
  putModerationMiss(miss: ModerationMiss): Promise<void>;
  /**
   * Records one pass (latest-wins on a same-second collision), with the
   * backlog under `classifier` counted in the same statement, and prunes rows
   * older than {@link OPERATIONAL_RETENTION_SECONDS} before it.
   */
  putModerationRun(
    classifier: Classifier,
    run: ModerationRunInput,
  ): Promise<void>;
  /** The most recent pass, or null before the first. */
  lastModerationRun(): Promise<ModerationRunRow | null>;
  /** Totals over passes with `startedAt >= sinceUnix`. */
  moderationTotalsSince(sinceUnix: number): Promise<ModerationTotals>;
}

/** What one moderation pass did. */
export interface ModerationPass {
  readonly classified: number;
  readonly hidden: number;
  readonly failed: number;
  /** US dollars billed for this pass's calls. */
  readonly cost: number;
  /**
   * Why the pass stopped before the end of what it selected, if it did. It
   * selects a bounded batch, so a pass that ends without one can still leave
   * a backlog.
   */
  readonly stopped: "deadline" | "classifier failed" | null;
}

/** What a pass reports about itself; the store counts the backlog. */
export interface ModerationRunInput extends ModerationPass {
  /** Unix seconds; the primary key. */
  readonly startedAt: number;
  readonly durationMs: number;
}

/** A recorded pass (`moderation_run`). */
export interface ModerationRunRow extends ModerationRunInput {
  /** Surveys without a verdict when the pass ended, shown meanwhile. */
  readonly unclassifiedSurveys: number;
  /** Public or revealed responses without a verdict, shown meanwhile. */
  readonly unclassifiedResponses: number;
  /** Items whose last attempt failed, waiting on the backoff. */
  readonly retrying: number;
}

/** See {@link ModerationStore.moderationTotalsSince}. */
export interface ModerationTotals {
  readonly runs: number;
  readonly classified: number;
  readonly hidden: number;
  readonly failed: number;
  /** Passes the classifier's failure ended. */
  readonly classifierFailures: number;
  /** US dollars. */
  readonly cost: number;
}

/**
 * The chip counts that depend on neither the caller's credentials nor a
 * search — every chip but `mine`. The refresh banks them with the envelope,
 * so a no-search list request reads them from the envelope it already holds
 * instead of aggregating the whole `survey_index`; they are recomputed (one
 * SQL aggregate) only on a refresh that changed rows or crossed an epoch
 * boundary, since `active`/`sealed`/`public` move at epoch turnover even
 * when the rows do not.
 */
export type BankedListCounts = Omit<SurveyListCounts, "mine">;

export const snapshotListCounts = (
  meta: SnapshotMeta,
): BankedListCounts | null =>
  meta.listCounts === null
    ? null
    : (JSON.parse(meta.listCounts) as BankedListCounts);

/**
 * The tip a stored snapshot published. Every field of a `ChainTip` is a plain
 * number, so the wire form round-trips through `JSON.parse` unwrapped — no
 * `fromJsonSafe` pass, and the value is usable as banked state rather than only
 * as body text.
 */
export const snapshotTip = (meta: SnapshotMeta): ChainTip =>
  JSON.parse(meta.tip) as ChainTip;

/** A resume point in the ascending `(slot, txHash)` scan order. */
export interface ScanCursor {
  readonly slot: number;
  readonly txHash: string;
}

/** An inclusive slot interval — the scope of one segment integration. */
export interface SlotRange {
  readonly fromSlot: number;
  readonly toSlot: number;
}

/**
 * Banked state of the windowed segment walker. `cursor` is the last chain
 * position whose slot segment is fully integrated into the materialized rows
 * — null means "walk from the config floor" (first windowed run, or a
 * generation rewind). `caughtUp` records how the next run resumes: true means
 * the last walk was exhausted at the tip (re-derive the settlement margin
 * below `cursor`); false means it was budget-capped (continue strictly after
 * the cursor pair). `generation` is the derivation generation the stored rows
 * were built under; deployed code carrying a different one must rewind the
 * cursor rather than trust them. `trickle` is where the drift-healing rescan
 * is in its rotation over the settled prefix.
 */
export interface ScanState {
  readonly cursor: ScanCursor | null;
  readonly caughtUp: boolean;
  readonly generation: number;
  readonly trickle: ScanCursor | null;
  /**
   * The chain the cursor is a position on. A refresh configured for another
   * network refuses to walk from it. Null only on a row banked before the
   * column existed; the next bank stamps it.
   */
  readonly network: string | null;
}

/**
 * The scan row as banked: the walker (null before the first windowed run) and
 * the two frontiers that ride the same row and are written on their own. The
 * settlement floor is the lowest expiration epoch not yet settled — everything
 * below it is decided for good, so the governance pass never asks about it
 * again. The finalization floor is the lowest end epoch still holding a survey
 * finalization expects to decide — below it every closed survey has emitted
 * its artifact or been judged permanently untalliable. Both read 0 before
 * anything is banked, which asks about everything once.
 */
export interface BankedScan {
  readonly walker: ScanState | null;
  readonly settlementFloor: number;
  readonly finalizationFloor: number;
  /** The latest epoch whose end was seen `k` blocks deep; 0 before any. */
  readonly finalThroughEpoch: number;
}

/**
 * One answer of the change selection: the rows stamped after the cursor's
 * row position and the keys tombstoned after its removed position, both at
 * or below the published generation, each in its own keyset order and each
 * bounded by the caller's limit on its own.
 */
export interface SurveyChanges {
  readonly rows: (SurveyIndexRow & { readonly changedAt: number })[];
  readonly removed: {
    readonly surveyKey: string;
    readonly deletedAt: number;
  }[];
}

/** A page query against the survey index (see `cardano-tessera-core` `page.ts`). */
export interface SurveyPageQuery {
  /** The snapshot tip's epoch — the open/closed boundary. */
  readonly tipEpoch: number;
  /** The published hidden survey keys, left out of every section and count. */
  readonly hidden: readonly string[];
  readonly filter: SurveyListFilter;
  /** `credentialKey` strings the `mine` filter matches owners against. */
  readonly credentials: readonly string[];
  /** Lowercased AND search terms. */
  readonly searchTerms: readonly string[];
  readonly cursor: import("cardano-tessera-core").SurveyCursor | null;
  /** Rows to return; callers pass limit+1 to detect a next page. */
  readonly limit: number;
}

/** A sections query against the survey index (see core's `pageSurveySections`). */
export interface SurveySectionQuery extends Omit<SurveyPageQuery, "cursor"> {
  /** Rows a closed section reads; `limit` is an open section's. */
  readonly closedLimit: number;
  /** The first slot of the tip's epoch: with `epochLength`, when an epoch ends. */
  readonly epochStartSlot: number;
  readonly epochLength: number;
}

/** A survey row in its section: the section (`bucket`) and its place there. */
export type SurveySectionRow = SurveyIndexRow & {
  readonly bucket: number;
  readonly sortKey: number;
};

/**
 * The materialized snapshot every serving route reads: survey rows, response
 * rows, and the envelope shared by both.
 */
export interface SnapshotStore {
  /**
   * Publish the envelope — the run's one write to it, at the end, once every
   * row it stamps with its generation has landed. Rows stamped by a run that
   * died before this stay invisible to the change selection until a later
   * run publishes over them, which is the honest reading.
   */
  publishSnapshotMeta(meta: SnapshotMeta): Promise<void>;
  /** The envelope, or null before the first refresh — the readiness signal. */
  snapshotMeta(): Promise<SnapshotMeta | null>;
  /**
   * One survey's bundle slice, or null if the snapshot doesn't have it. The
   * responses are ALL of them, raw and undeduped — client-side audit and
   * re-tally need the whole set — ordered by (slot, txHash, responseIndex) so
   * a body is byte-stable between refreshes. Survey and responses are read
   * together: separately, a refresh landing between the two reads would pair
   * one run's survey with the next run's responses.
   */
  /**
   * One survey's row plus a page of its responses, read together: separately, a
   * refresh landing between the two reads would pair one run's survey with the
   * next's responses. `page.cursor` is exclusive; `page.limit` bounds the read,
   * so no request costs a survey's whole participation.
   */
  surveyBundle(
    surveyKey: string,
    page: { cursor: ResponseCursor | null; limit: number },
  ): Promise<SurveyBundleRows | null>;
  /**
   * Survey keys any of `credentials` responded to (`credentialKey` form). Raw
   * membership, no dedupe or validity filter — this feeds "surveys I answered".
   */
  respondedSurveyKeys(credentials: readonly string[]): Promise<string[]>;
  /**
   * The stored responses one transaction carried, in response-index order —
   * exact-transaction membership, which `respondedSurveyKeys` cannot answer:
   * per-credential membership can't tell a replacement from the response it
   * superseded. A transaction with no stored responses is an empty list, not
   * an error — "not indexed yet" is its ordinary meaning.
   */
  responsesByTx(txHash: string): Promise<StoredResponse[]>;
  /**
   * One page in (bucket ASC, slot DESC, key ASC) order, where bucket is
   * 0 gov-linked / 1 open / 2 closed computed against `tipEpoch`. Each row
   * carries its computed bucket (the cursor needs it).
   */
  surveyIndexPage(
    q: SurveyPageQuery,
  ): Promise<(SurveyIndexRow & { bucket: number })[]>;
  /**
   * The first `q.limit` rows of each open Explore section and `q.closedLimit`
   * of each closed one, in section order, each with its section's row count
   * (`total`).
   */
  surveySectionHeads(
    q: SurveySectionQuery,
  ): Promise<(SurveySectionRow & { readonly total: number })[]>;
  /** The rows of `cursor`'s section after it, as many as that section reads. */
  surveySectionPage(
    q: SurveySectionQuery,
    cursor: import("cardano-tessera-core").SurveyCursor,
  ): Promise<SurveySectionRow[]>;
  /** Global chip counts over the search-matching set, hidden surveys left out. */
  surveyIndexCounts(
    tipEpoch: number,
    credentials: readonly string[],
    searchTerms: readonly string[],
    hidden: readonly string[],
  ): Promise<SurveyListCounts>;
  /**
   * Surveys owned by any of `credentials` — the `mine` chip, the one count
   * the banked {@link BankedListCounts} cannot carry. O(owned) via the
   * `survey_index_owner` index.
   */
  ownedSurveyCount(
    credentials: readonly string[],
    hidden: readonly string[],
  ): Promise<number>;
  /** The banked scan row, whole — one read serves the walker and both floors. */
  scanState(): Promise<BankedScan>;
  /**
   * Bank the walker state, whole. Written only after the segment it describes
   * has been reconciled: a banked cursor past unreconciled slots would settle
   * a gap in for good, while a reconciled segment with an unbanked cursor
   * only costs an idempotent re-walk.
   */
  putScanState(state: ScanState): Promise<void>;
  /**
   * Atomically reconcile one slot segment: upsert the given survey
   * projections (in-window and touched-outside alike), upsert the response
   * and cancellation rows, and delete rows whose slot lies in `range` but
   * whose key the arguments don't carry — a row the segment listing didn't
   * see has rolled back. Rows outside `range` are never deletion candidates,
   * so settled history survives however little the segment covers; a null
   * `range` (an incomplete scan — a listed tx may be missing its record)
   * upserts without sweeping anything. Writes the recounted surveys' banks in
   * the same transaction. Every survey row written is stamped with
   * `generation` and every one swept leaves a tombstone under it, for the
   * change selection. Returns the number of rows the reconcile actually
   * changed (banks and tombstones excluded) — the banked list counts'
   * recompute trigger.
   */
  reconcileSegment(
    range: SlotRange | null,
    surveys: readonly SurveyIndexRow[],
    responses: readonly ResponseRow[],
    cancellations: readonly CancellationRow[],
    banks: readonly ResponseCountBank[],
    generation: number,
  ): Promise<number>;
  /**
   * The change selection's read: rows and removals strictly after `cursor`
   * and at or below `publishedAt`, at most `limit` of each. Two keyed reads
   * in one round trip — a refresh cannot land between them. A `hidden`
   * survey is never a changed row, and its tombstone reads as a removal.
   */
  surveyChanges(
    cursor: ChangesCursor,
    publishedAt: number,
    limit: number,
    hidden: readonly string[],
  ): Promise<SurveyChanges>;
  /** The stored projections of `keys`, in key order; unknown keys are absent. */
  surveyRowsByKeys(keys: readonly string[]): Promise<SurveyIndexRow[]>;
  /**
   * Every stored response of the given surveys, records included — what
   * finalization tallies and validation revives. Not a count input: a
   * survey's responder count reads identities from the index.
   */
  responseRowsForSurveys(surveyKeys: readonly string[]): Promise<ResponseRow[]>;

  /**
   * The identity keys of the given surveys' stored responses at or above each
   * survey's own `fromSlot`, in no particular order — a recount's stored
   * half. Read from the identity index, so no record is touched; `fromSlot`
   * 0 reads a survey whole, a banked survey reads only its window.
   */
  responseIdentitiesFrom(
    requests: readonly { surveyKey: string; fromSlot: number }[],
  ): Promise<ResponseIdentity[]>;
  /**
   * For each survey, what the given identity keys already look like among its
   * stored responses below `belowSlot` — the probe that tells a window key
   * apart from a new responder against a banked settled count, and a refuted
   * key that survives elsewhere from one that does not. A key absent from the
   * inner map has no row down there at all. One index seek per key.
   */
  settledResponseKeys(
    requests: readonly {
      surveyKey: string;
      belowSlot: number;
      keys: readonly { role: number; credential: string }[];
    }[],
  ): Promise<Map<string, Map<string, SettledIdentity>>>;
  /**
   * What integration reads before it knows which surveys a segment touches,
   * in one round trip: the stored surveys, responses and cancellations with
   * slot in `range` (records excluded for both) — the pre-sweep window state,
   * where a row the listing lacks is about to be swept and a row whose slot
   * moved needs a recount; the stored link slices of surveys ending at or
   * after `linkHorizon` (a survey whose slice differs from the current pass
   * re-projects even when no tx touched it; null skips the read); and the
   * surveys whose verified-while-open cancellation just expired at `tipEpoch`
   * — `cancelled` set, no final state decided, closed — whose projections went
   * stale the moment their epoch turned; and the surveys whose stored
   * `refuted_count` no longer matches their refuted rows, whose audited counts
   * went stale when a verdict landed after their last projection. Empty
   * response and cancellation lists for a null `range`.
   */
  sweepInputs(
    range: SlotRange | null,
    linkHorizon: number | null,
    tipEpoch: number,
  ): Promise<SweepInputs>;
  /**
   * Everything a projection rebuild reads about the given surveys, in one
   * round trip: their stored rows (unknown keys absent), every stored
   * cancellation targeting them, their banked settled counts (a survey never
   * banked is absent) and their final states — the artifact-backed ones
   * derived from the stored artifact JSON at query time (`json_extract`)
   * rather than a denormalized column (artifacts are immutable, and the JSON
   * stays the single source of truth), the untalliable ones read from
   * `untalliable_survey`.
   */
  touchedRows(surveyKeys: readonly string[]): Promise<TouchedRows>;
  /**
   * Stamp final states (and the `cancelled` flag a cancelled one implies)
   * onto the given surveys' rows where not already decided, under the
   * deciding run's `generation`, returning how many rows changed. Idempotent
   * — called every refresh with everything the pass decided, it applies this
   * pass's finalizations and heals drift in one statement.
   */
  markFinalStates(
    entries: readonly FinalStateEntry[],
    generation: number,
  ): Promise<number>;
  /**
   * Distinct `end_epoch` values at or after `minEndEpoch` across the stored
   * surveys, ascending — the governance-link pass's input. The bound is the
   * settlement floor minus one: an epoch below it is settled, its links are
   * frozen into the rows, and asking again could only return the same answer.
   */
  surveyEndEpochs(minEndEpoch: number): Promise<number[]>;
  /**
   * Stored surveys ending in `[floorEpoch, tipEpoch)` with no row in
   * `tally_artifact` — finalization's candidate set, in key order. The floor is
   * what bounds it: below it every survey is decided, so neither its row nor
   * its artifact is read at all.
   */
  unfinalizedClosedSurveyRows(
    floorEpoch: number,
    tipEpoch: number,
  ): Promise<SurveyIndexRow[]>;
  close(): void;
}

/** What the backend wires together: snapshot + hides + moderation + tally + scan + links + health. */
export type BackendStore = SnapshotStore &
  HideStore &
  ModerationStore &
  TallyStore &
  ScanCacheStore &
  GovLinkStore &
  HealthStore &
  LeaseStore;
