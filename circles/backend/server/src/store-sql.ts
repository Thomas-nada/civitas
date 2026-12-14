/**
 * The one {@link BackendStore} implementation: SQLite-dialect SQL over a
 * {@link SqlDriver}. Runtimes differ only in the driver they supply
 * (`store-node.ts`, `store-libsql.ts`), so the schema, the
 * queries and the latest-wins / insert-or-ignore semantics have a single
 * definition and cannot drift between deployments.
 *
 * Every fixed statement lives here, with the method that issues it; SQL whose
 * shape varies with the request — search terms, credential lists, key chunks,
 * the reconciliation program — is composed in `sqlBuilders.ts`.
 */

import type { SurveyListCounts } from "cardano-tessera-client";
import {
  parseKoiosJson,
  stringifyKoiosJson,
  type ResolvedNativeScript,
} from "cardano-tessera-koios";
import type { ResponseCursor } from "cardano-tessera-core";
import {
  BINDABLE_ROLES,
  type GovLink,
  type GovLinkDoc,
  type NativeScriptInfo,
} from "cip-179/domain";

import type { Misses } from "./backoff";
import type { ChangesCursor } from "./changes";
import type {
  ArtifactRow,
  BackendStore,
  BankedScan,
  BankedScriptLookup,
  FinalStateEntry,
  FinalStates,
  HideDecision,
  HideKind,
  HideLogRow,
  Hidden,
  LeaseName,
  ModerationMiss,
  ModerationRunInput,
  ModerationRunRow,
  ModerationTotals,
  ModerationVerdictRow,
  ResponseToClassify,
  SurveyToClassify,
  CancellationRow,
  StoredValidation,
  DbGovEpochRow,
  RefreshRunInput,
  RefreshRunRow,
  RefreshTotals,
  RefutedResponse,
  RevalidationInputs,
  ResponseCountBank,
  ResponseIdentity,
  ResponseRow,
  ScanState,
  StoredResponse,
  SealedRevealRow,
  SettledGovEpoch,
  SettledIdentity,
  SlotRange,
  SnapshotMeta,
  SqlDriver,
  SqlQuery,
  SurveyBundleRows,
  SurveyChanges,
  SweepInputs,
  TouchedRows,
  SurveyIndexRow,
  SurveyPageQuery,
  UpstreamCalls,
  UpstreamTotals,
  ValidatedLinkCursor,
  ValidatedResponseRow,
  WeightRow,
} from "./store";
import {
  govEpochFromDb,
  OPERATIONAL_RETENTION_SECONDS,
  responseIdentityKey,
  tallyBucket,
  UPSTREAM_KINDS,
  upstreamTotalsFrom,
  validationKey,
} from "./store";
import {
  CANCELLATION_ROW_COLUMNS,
  STORED_RESPONSE_COLUMNS,
  SURVEY_ROW_COLUMNS,
  artifactStatesSql,
  cachedByTxHashSql,
  cancellationsBySurveysSql,
  changedSurveysSql,
  hideChangeSql,
  storedValidationsSql,
  cachedScriptLookupsSql,
  markFinalStatesSql,
  ownedCountSql,
  putUntalliableSql,
  untalliableKeysSql,
  respondedSql,
  refutedIdentitiesSql,
  removedSurveysSql,
  responseCountBanksSql,
  responseIdentitiesSql,
  responsesBySurveysSql,
  segmentReconciliationSql,
  settledResponseKeysSql,
  snapshotMetaUpsertSql,
  STALE_REFUTED_SURVEYS,
  surveyCountsSql,
  surveyPageSql,
  surveysByKeysSql,
  surveySectionHeadsSql,
  surveySectionPageSql,
  responsesForSurveyPageSql,
  JSON_KEY_SET,
} from "./sqlBuilders";

const query = (sql: string, ...params: unknown[]): SqlQuery => ({
  sql,
  params,
});

/** SQLite has no boolean; a nullable flag round-trips through 0/1/NULL. */
const bit = (value: boolean): number => (value ? 1 : 0);
const nullableBit = (value: boolean | null): number | null =>
  value === null ? null : bit(value);

/** How a `validated_response` row arrives: its booleans are integers. */
export interface DbValidatedRow extends Omit<
  ValidatedResponseRow,
  "proofOk" | "wellFormed"
> {
  proofOk: number | null;
  wellFormed: number;
}

export const validatedFromDb = (r: DbValidatedRow): ValidatedResponseRow => ({
  ...r,
  proofOk: r.proofOk === null ? null : r.proofOk !== 0,
  wellFormed: r.wellFormed !== 0,
});

interface DbRefreshRunRow extends Omit<
  RefreshRunRow,
  "ok" | "govLinksOk" | "incomplete"
> {
  ok: number;
  govLinksOk: number;
  incomplete: number;
}

export const VALIDATED_COLUMNS = `tx_hash AS txHash, response_index AS responseIndex,
       survey_key AS surveyKey, role, credential, slot,
       epoch_no AS epochNo, block_index AS blockIndex,
       proof_ok AS proofOk, linked_action_id AS linkedActionId,
       well_formed AS wellFormed, checked_at AS checkedAt,
       script_lookups AS scriptLookups`;

export const ARTIFACT_COLUMNS = `survey_key AS surveyKey, end_epoch AS endEpoch,
       artifact_hash AS artifactHash, artifact, created_at AS createdAt`;

const REFRESH_RUN_COLUMNS = `started_at AS startedAt, duration_ms AS durationMs,
       cpu_ms AS cpuMs, db_round_trips AS dbRoundTrips,
       upstream_requests AS upstreamRequests, koios_calls AS koiosCalls,
       ok, error, gov_links_ok AS govLinksOk, incomplete, surveys, responses,
       payload_bytes AS payloadBytes, validation_backlog AS validationBacklog`;

const BINDABLE = [...BINDABLE_ROLES].sort((a, b) => a - b);

/**
 * The distinct link-set cursors completed verdicts are pinned to, per survey
 * ending at or after the bound. Only bindable roles: no other verdict
 * re-evaluates on a link change, so no other row can put a survey back on the
 * candidate list. Driven from `survey_index_end_epoch` into the per-survey
 * verdict index, so verdicts of surveys below the bound are never read.
 * Binds: (minEndEpoch).
 */
const VALIDATED_LINK_CURSORS = `
  SELECT DISTINCT survey_key AS surveyKey,
         linked_action_id AS linkedActionId
  FROM validated_response
  WHERE survey_key IN (SELECT survey_key FROM survey_index WHERE end_epoch >= ?)
    AND block_index IS NOT NULL AND proof_ok IS NOT NULL
    AND role IN (${BINDABLE.map(() => "?").join(", ")})`;

/**
 * The enrichment-retry predicate, spelled once: it is the WHERE clause of the
 * partial index `validated_response_incomplete`, which SQLite only uses for a
 * query whose own WHERE clause matches it.
 */
const INCOMPLETE = "block_index IS NULL OR proof_ok IS NULL";

/** Surveys with a verdict still awaiting an enrichment retry. */
const INCOMPLETE_VALIDATION_SURVEYS = `
  SELECT DISTINCT survey_key AS surveyKey FROM validated_response
  WHERE ${INCOMPLETE}`;

/**
 * Surveys with a verdict parked on a native script whose end epoch is final,
 * owed their last lookup; the partial index on `script_lookups` serves it.
 * Binds: (finalThroughEpoch).
 */
const PARKED_SCRIPT_SURVEYS = `
  SELECT DISTINCT survey_key AS surveyKey FROM validated_response
  WHERE script_lookups IS NOT NULL AND proof_ok = 0
    AND survey_key IN (SELECT survey_key FROM survey_index WHERE end_epoch <= ?)`;

const SNAPSHOT_META_SELECT = `
  SELECT tip, incomplete, fetched_at AS fetchedAt, list_counts AS listCounts,
         settling, hidden, hide_seq AS hideSeq
  FROM snapshot_meta WHERE id = 1`;

const HIDE_LOG_SELECT = `
  SELECT seq, kind, key, action, case_id AS caseId, at, decided_by AS decidedBy
  FROM hide_log ORDER BY seq`;

/** The keys whose latest decision is `hide`, read along `hide_log_key`. */
const HIDDEN_KEYS_SELECT = `
  SELECT kind, key FROM hide_log h
  WHERE action = 'hide'
    AND seq = (SELECT MAX(seq) FROM hide_log
               WHERE kind = h.kind AND key = h.key)
  ORDER BY kind, key`;

/** `MAX` of the rowid alias is one seek to the table's last entry. */
const HIDE_LOG_SEQ_SELECT = `SELECT COALESCE(MAX(seq), 0) AS seq FROM hide_log`;

/** The response key, as `hide_log` and `moderation_verdict` hold it. */
const RESPONSE_KEY = "r.tx_hash || ':' || r.response_index";

/** A fallback verdict covers the item until its verified document is available. */
const verdictMatches = (kind: "survey" | "response") =>
  `v.kind = '${kind}' AND v.key = ${kind === "survey" ? "s.survey_key" : RESPONSE_KEY}
   AND v.provider = ?1 AND v.model = ?2`;
const unjudged = (kind: "survey" | "response") =>
  `NOT EXISTS (SELECT 1 FROM moderation_verdict v WHERE ${verdictMatches(kind)}
    AND (v.provisional = 0 OR c.survey_key IS NULL))`;
const fallbackId = (kind: "survey" | "response") =>
  `(SELECT v.id FROM moderation_verdict v WHERE ${verdictMatches(kind)} AND v.provisional = 1)`;
const CONTENT_JOIN =
  "LEFT JOIN survey_content c ON c.survey_key = s.survey_key";

/** Response `r`'s reveal, as `sr`; none for a public one or before reveal. */
const REVEAL_JOIN = `LEFT JOIN sealed_reveal sr
  ON sr.tx_hash = r.tx_hash AND sr.response_index = r.response_index`;

/** Response `r` has text to judge: it is public, or sealed and revealed. */
const RESPONSE_READABLE = `(
  json_extract(r.record, '$.response.answers.type') = 'public'
  OR sr.tx_hash IS NOT NULL)`;

/** Binds: (provider, model, nowSec, limit). */
const SURVEYS_TO_CLASSIFY = `
  SELECT s.survey_key AS key, s.record, c.document, ${fallbackId("survey")} AS fallbackId,
         COALESCE(m.misses, 0) AS misses
  FROM survey_index s
  ${CONTENT_JOIN}
  LEFT JOIN moderation_miss m ON m.kind = 'survey' AND m.key = s.survey_key
  WHERE ${unjudged("survey")}
    AND (m.key IS NULL OR m.retry_at <= ?3)
  ORDER BY s.slot, s.survey_key
  LIMIT ?4`;

/** Binds: (provider, model, nowSec, limit). */
const RESPONSES_TO_CLASSIFY = `
  SELECT ${RESPONSE_KEY} AS key, r.record,
         sr.response AS revealed, s.record AS survey, c.document, ${fallbackId("response")} AS fallbackId,
         COALESCE(m.misses, 0) AS misses
  FROM response r
  JOIN survey_index s ON s.survey_key = r.survey_key
  LEFT JOIN survey_content c ON c.survey_key = r.survey_key
  ${REVEAL_JOIN}
  LEFT JOIN moderation_miss m
    ON m.kind = 'response' AND m.key = ${RESPONSE_KEY}
  WHERE ${unjudged("response")} AND ${RESPONSE_READABLE}
    AND (m.key IS NULL OR m.retry_at <= ?3)
  ORDER BY r.slot, r.tx_hash, r.response_index
  LIMIT ?4`;

/** Binds: (provider, model, run fields…), the backlog counted under ?1, ?2. */
const PUT_MODERATION_RUN = `
  INSERT OR REPLACE INTO moderation_run
    (started_at, duration_ms, classified, hidden, failed, cost, stopped,
     unclassified_surveys, unclassified_responses, retrying)
  VALUES (?3, ?4, ?5, ?6, ?7, ?8, ?9,
    (SELECT COUNT(*) FROM survey_index s ${CONTENT_JOIN} WHERE ${unjudged("survey")}),
    (SELECT COUNT(*) FROM response r JOIN survey_index s ON s.survey_key = r.survey_key
     ${CONTENT_JOIN} ${REVEAL_JOIN} WHERE ${unjudged("response")} AND ${RESPONSE_READABLE}),
    (SELECT COUNT(*) FROM moderation_miss))`;

const MODERATION_RUN_COLUMNS = `started_at AS startedAt,
       duration_ms AS durationMs, classified, hidden, failed, cost, stopped,
       unclassified_surveys AS unclassifiedSurveys,
       unclassified_responses AS unclassifiedResponses, retrying`;

/**
 * An operator decision is final. Record only changes in automatic visibility.
 * Binds: (kind, key, caseId, at, action).
 */
const CLASSIFIER_DECISION = `
  INSERT INTO hide_log (kind, key, action, case_id, at, decided_by)
  SELECT ?1, ?2, ?5, ?3, ?4, 'classifier'
  WHERE NOT EXISTS (
          SELECT 1 FROM hide_log
          WHERE kind = ?1 AND key = ?2 AND decided_by = 'operator')
    AND COALESCE((SELECT action FROM hide_log
                  WHERE kind = ?1 AND key = ?2
                  ORDER BY seq DESC LIMIT 1), 'unhide') <> ?5`;

/** Stored link slices inside the caller's end-epoch horizon. Binds: (minEndEpoch). */
const SURVEY_GOV_LINKS_SELECT = `
  SELECT survey_key AS surveyKey, gov_links AS govLinks
  FROM survey_index WHERE end_epoch >= ? AND gov_links <> '[]'`;

/** The survey half of a bundle — only the columns the body carries. */
const SURVEY_BUNDLE_SELECT = `
  SELECT record, cancellations, gov_links AS govLinks
  FROM survey_index WHERE survey_key = ?`;

/**
 * One transaction's stored responses — a prefix seek on the
 * (tx_hash, response_index) primary key. Binds: (txHash).
 */
const RESPONSES_BY_TX_SELECT = `
  SELECT ${STORED_RESPONSE_COLUMNS} FROM response
  WHERE tx_hash = ?
  ORDER BY response_index`;

const SCAN_STATE_UPSERT = `
  INSERT INTO scan_state
    (id, cursor_slot, cursor_tx_hash, caught_up, generation, trickle_slot,
     trickle_tx_hash, network)
  VALUES (1, ?, ?, ?, ?, ?, ?, ?)
  ON CONFLICT(id) DO UPDATE SET
    cursor_slot = excluded.cursor_slot,
    cursor_tx_hash = excluded.cursor_tx_hash,
    caught_up = excluded.caught_up,
    generation = excluded.generation,
    trickle_slot = excluded.trickle_slot,
    trickle_tx_hash = excluded.trickle_tx_hash,
    network = excluded.network`;

const SCAN_STATE_SELECT = `
  SELECT cursor_slot AS cursorSlot, cursor_tx_hash AS cursorTxHash,
         caught_up AS caughtUp, generation,
         trickle_slot AS trickleSlot, trickle_tx_hash AS trickleTxHash,
         network, settlement_floor AS settlementFloor,
         finalization_floor AS finalizationFloor,
         final_through_epoch AS finalThroughEpoch
  FROM scan_state WHERE id = 1`;

/** As stored: each cursor is a pair of columns, NULL together. */
interface DbScanStateRow {
  readonly cursorSlot: number | null;
  readonly cursorTxHash: string | null;
  readonly caughtUp: number;
  readonly generation: number;
  readonly trickleSlot: number | null;
  readonly trickleTxHash: string | null;
  readonly network: string | null;
  readonly settlementFloor: number;
  readonly finalizationFloor: number;
  readonly finalThroughEpoch: number;
}

const bankedScanFromDb = (r: DbScanStateRow | null): BankedScan => ({
  walker:
    r === null
      ? null
      : {
          cursor:
            r.cursorSlot === null || r.cursorTxHash === null
              ? null
              : { slot: r.cursorSlot, txHash: r.cursorTxHash },
          caughtUp: r.caughtUp !== 0,
          generation: r.generation,
          trickle:
            r.trickleSlot === null || r.trickleTxHash === null
              ? null
              : { slot: r.trickleSlot, txHash: r.trickleTxHash },
          network: r.network,
        },
  settlementFloor: r?.settlementFloor ?? 0,
  finalizationFloor: r?.finalizationFloor ?? 0,
  finalThroughEpoch: r?.finalThroughEpoch ?? 0,
});

/**
 * The settlement floor, written on its own so an incomplete scan — which must
 * not bank a cursor — can still bank what the governance pass settled. Before
 * the first cursor there is no row, and the update is a no-op: the floor reads
 * 0, which asks about everything.
 */
const SETTLEMENT_FLOOR_UPDATE = `
  UPDATE scan_state SET settlement_floor = ? WHERE id = 1`;

/** The finalization floor, on the same row and by the same rule. */
const FINALIZATION_FLOOR_UPDATE = `
  UPDATE scan_state SET finalization_floor = ? WHERE id = 1`;

/** The latest final epoch, on the same row and by the same rule. */
const FINAL_THROUGH_EPOCH_UPDATE = `
  UPDATE scan_state SET final_through_epoch = ? WHERE id = 1`;

/** The window's stored responses, records excluded. Binds: (fromSlot, toSlot). */
const RESPONSES_IN_SLOT_RANGE = `
  SELECT ${STORED_RESPONSE_COLUMNS} FROM response
  WHERE slot BETWEEN ? AND ?`;

/**
 * The window's stored survey keys — which of them the segment no longer lists
 * is a rolled-back definition, and its responses stop being countable against
 * a rule that no longer exists. Binds: (fromSlot, toSlot).
 */
const SURVEYS_IN_SLOT_RANGE = `
  SELECT survey_key AS surveyKey FROM survey_index
  WHERE slot BETWEEN ? AND ?`;

/** The window's stored cancellations. Binds: (fromSlot, toSlot). */
const CANCELLATIONS_IN_SLOT_RANGE = `
  SELECT ${CANCELLATION_ROW_COLUMNS} FROM cancellation
  WHERE slot BETWEEN ? AND ?
  ORDER BY slot, tx_hash`;

/**
 * Surveys whose verified-while-open cancellation expired at close (no final
 * state decided yet backs it). Binds: (tipEpoch).
 */
const STALE_CANCELLED_SURVEYS = `
  SELECT survey_key AS surveyKey FROM survey_index
  WHERE cancelled = 1 AND final_state IS NULL AND end_epoch < ?`;

/**
 * The governance pass's input: which end epochs any stored survey has, from
 * the settlement horizon up. Binds: (minEndEpoch).
 */
const SURVEY_END_EPOCHS = `
  SELECT DISTINCT end_epoch AS endEpoch FROM survey_index
  WHERE end_epoch >= ?
  ORDER BY end_epoch`;

/**
 * Finalization's candidate set: closed at the tip, no artifact yet, from its
 * floor up — below which every survey is decided, so neither the rows nor the
 * artifacts down there are worth reading. Binds: (floorEpoch, tipEpoch,
 * floorEpoch).
 */
const UNFINALIZED_CLOSED_SURVEYS = `
  SELECT ${SURVEY_ROW_COLUMNS} FROM survey_index
  WHERE end_epoch >= ? AND end_epoch < ?
    AND survey_key NOT IN (
      SELECT survey_key FROM tally_artifact WHERE end_epoch >= ?)
  ORDER BY survey_key`;

/**
 * The proof-cache prune's drop set. `live` is bounded by the horizon and
 * deliberately unordered: with an `ORDER BY` the planner (which has no
 * statistics: nothing runs `ANALYZE`) walks the whole primary key instead of
 * seeking `survey_index_end_epoch`. Each banked hash is then probed against the three
 * tables that could claim it — a survey key is "<txHash>:<index>", so a
 * definition is a prefix seek. Binds: (minEndEpoch, minEndEpoch).
 */
/**
 * The banked script hashes no live survey names — {@link
 * UNCLAIMED_TX_PROOF_HASHES}'s live set, each hash probed as a live survey's
 * owner (`survey_index_owner`) and as a live response's credential
 * (`response_credential`). A cancellation proves its survey's owner, so the
 * owner covers it. Binds: (minEndEpoch, minEndEpoch).
 */
const UNCLAIMED_SCRIPT_HASHES = `
  WITH live AS MATERIALIZED (
    SELECT survey_key FROM survey_index
    WHERE end_epoch >= ?
      AND survey_key NOT IN (
        SELECT survey_key FROM tally_artifact WHERE end_epoch >= ?))
  SELECT c.script_hash AS scriptHash FROM script_lookup_cache c
  WHERE NOT EXISTS (
      SELECT 1 FROM survey_index s
      WHERE s.owner = 'script:' || c.script_hash AND s.survey_key IN live)
    AND NOT EXISTS (
      SELECT 1 FROM response r
      WHERE r.credential = 'script:' || c.script_hash
        AND r.survey_key IN live)`;

const UNCLAIMED_TX_PROOF_HASHES = `
  WITH live AS MATERIALIZED (
    SELECT survey_key FROM survey_index
    WHERE end_epoch >= ?
      AND survey_key NOT IN (
        SELECT survey_key FROM tally_artifact WHERE end_epoch >= ?))
  SELECT c.tx_hash AS txHash FROM tx_proof_cache c
  WHERE NOT EXISTS (
      SELECT 1 FROM response r
      WHERE r.tx_hash = c.tx_hash AND r.survey_key IN live)
    AND NOT EXISTS (
      SELECT 1 FROM cancellation x
      WHERE x.tx_hash = c.tx_hash AND x.survey_key IN live)
    AND NOT EXISTS (
      SELECT 1 FROM live l
      WHERE l.survey_key >= c.tx_hash || ':'
        AND l.survey_key < c.tx_hash || ';')`;

/** As stored: booleans are 0/1 integers. */
export interface DbSurveyRow extends Omit<
  SurveyIndexRow,
  "sealed" | "cancelled" | "govLinked" | "talliable"
> {
  readonly sealed: number;
  readonly cancelled: number;
  readonly govLinked: number;
  readonly talliable: number;
}

/** A page row additionally carries its computed section bucket. */
interface DbSurveyIndexRow extends DbSurveyRow {
  readonly bucket: number;
}

export const surveyRowFromDb = (r: DbSurveyRow): SurveyIndexRow => ({
  ...r,
  sealed: r.sealed !== 0,
  cancelled: r.cancelled !== 0,
  govLinked: r.govLinked !== 0,
  talliable: r.talliable !== 0,
});

/** How a `response` row arrives: its one boolean is an integer. */
export interface DbResponseRow extends Omit<ResponseRow, "countable"> {
  readonly countable: number;
}

export const responseRowFromDb = (r: DbResponseRow): ResponseRow => ({
  ...r,
  countable: r.countable !== 0,
});

const surveyIndexRowFromDb = (
  r: DbSurveyIndexRow,
): SurveyIndexRow & { bucket: number } => ({
  ...surveyRowFromDb(r),
  bucket: r.bucket,
});

/** Counts come back as SQLite integers already shaped like the counts type. */
const countsFromDb = (r: Record<string, number>): SurveyListCounts => ({
  all: r["all"] ?? 0,
  linked: r["linked"] ?? 0,
  active: r["active"] ?? 0,
  sealed: r["sealed"] ?? 0,
  public: r["public"] ?? 0,
  mine: r["mine"] ?? 0,
});

/** Each lease is the one row of its own table. */
const leaseTable = (name: LeaseName): string => `${name}_lease`;

/**
 * Take the lease for one run: insert it, or steal it iff the incumbent has
 * expired. The `WHERE` makes that an atomic test-and-set — a conflicting row
 * that is still live matches nothing, so the statement affects no rows and
 * `RETURNING` yields none, which is how the loser learns it lost.
 *
 * Binds: (holder, expiresAt, nowSec).
 */
const leaseAcquire = (name: LeaseName): string => `
  INSERT INTO ${leaseTable(name)} (id, holder, expires_at) VALUES (1, ?, ?)
  ON CONFLICT(id) DO UPDATE SET
    holder = excluded.holder,
    expires_at = excluded.expires_at
    WHERE ${leaseTable(name)}.expires_at <= ?
  RETURNING holder
`;

/**
 * Release by token, so a run that overran its TTL and was superseded cannot
 * free the lease its successor now holds. Binds: (holder).
 */
const leaseRelease = (name: LeaseName): string =>
  `DELETE FROM ${leaseTable(name)} WHERE id = 1 AND holder = ?`;

export function sqlBackendStore(driver: SqlDriver): BackendStore {
  // An empty batch reaches no database.
  let roundTrips = 0;
  const db: SqlDriver = {
    all<T>(q: SqlQuery): Promise<T[]> {
      roundTrips += 1;
      return driver.all<T>(q);
    },
    batchAll<T>(qs: readonly SqlQuery[]): Promise<T[][]> {
      if (qs.length > 0) roundTrips += 1;
      return driver.batchAll<T>(qs);
    },
    batchWrite(qs: readonly SqlQuery[]): Promise<number[]> {
      if (qs.length > 0) roundTrips += 1;
      return driver.batchWrite(qs);
    },
    close: () => driver.close(),
  };

  /** The first row, or null — every "at most one row" read. */
  const first = async <T>(q: SqlQuery): Promise<T | null> =>
    (await db.all<T>(q))[0] ?? null;

  const write = async (q: SqlQuery): Promise<void> => {
    await db.batchWrite([q]);
  };

  return {
    async storedValidationsForTxs(
      txHashes: readonly string[],
    ): Promise<Map<string, StoredValidation>> {
      const out = new Map<string, StoredValidation>();
      if (txHashes.length === 0) return out;
      const batches = await db.batchAll<
        { txHash: string; responseIndex: number; complete: number } & Omit<
          StoredValidation,
          "complete"
        >
      >(storedValidationsSql(txHashes));
      for (const rows of batches) {
        for (const r of rows)
          out.set(validationKey(r.txHash, r.responseIndex), {
            complete: r.complete !== 0,
            linkedActionId: r.linkedActionId,
            slot: r.slot,
            epochNo: r.epochNo,
            scriptLookups: r.scriptLookups,
          });
      }
      return out;
    },
    async revalidationInputs(
      finalizationFloor: number,
      finalThroughEpoch: number,
    ): Promise<RevalidationInputs> {
      const [cursors, retry, parked] = await db.batchAll([
        query(VALIDATED_LINK_CURSORS, finalizationFloor, ...BINDABLE),
        query(INCOMPLETE_VALIDATION_SURVEYS),
        query(PARKED_SCRIPT_SURVEYS, finalThroughEpoch),
      ]);
      return {
        cursors: cursors as ValidatedLinkCursor[],
        retrySurveys: [
          ...new Set(
            [...retry, ...parked].map(
              (r) => (r as { surveyKey: string }).surveyKey,
            ),
          ),
        ],
      };
    },
    async upsertValidatedResponses(
      rows: readonly ValidatedResponseRow[],
    ): Promise<void> {
      await db.batchWrite(
        rows.map((r) =>
          query(
            `INSERT INTO validated_response
               (tx_hash, response_index, survey_key, role, credential,
                slot, epoch_no, block_index, proof_ok, linked_action_id,
                well_formed, checked_at, script_lookups)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT(tx_hash, response_index) DO UPDATE SET
               survey_key = excluded.survey_key,
               role = excluded.role,
               credential = excluded.credential,
               slot = excluded.slot,
               epoch_no = excluded.epoch_no,
               block_index = excluded.block_index,
               proof_ok = excluded.proof_ok,
               linked_action_id = excluded.linked_action_id,
               well_formed = excluded.well_formed,
               checked_at = excluded.checked_at,
               script_lookups = excluded.script_lookups`,
            r.txHash,
            r.responseIndex,
            r.surveyKey,
            r.role,
            r.credential,
            r.slot,
            r.epochNo,
            r.blockIndex,
            nullableBit(r.proofOk),
            r.linkedActionId,
            bit(r.wellFormed),
            r.checkedAt,
            r.scriptLookups,
          ),
        ),
      );
    },
    async validatedForSurvey(
      surveyKey: string,
      txHashes?: readonly string[],
    ): Promise<ValidatedResponseRow[]> {
      if (txHashes?.length === 0) return [];
      const rows = await db.all<DbValidatedRow>(
        txHashes
          ? query(
              `SELECT ${VALIDATED_COLUMNS}
               FROM validated_response
               WHERE survey_key = ? AND tx_hash IN ${JSON_KEY_SET}`,
              surveyKey,
              JSON.stringify([...new Set(txHashes)]),
            )
          : query(
              `SELECT ${VALIDATED_COLUMNS}
               FROM validated_response WHERE survey_key = ?`,
              surveyKey,
            ),
      );
      return rows.map(validatedFromDb);
    },
    async refutedIdentities(
      surveyKeys: readonly string[],
    ): Promise<Map<string, RefutedResponse[]>> {
      const out = new Map<string, RefutedResponse[]>();
      if (surveyKeys.length === 0) return out;
      const batches = await db.batchAll<
        RefutedResponse & { surveyKey: string }
      >(refutedIdentitiesSql(surveyKeys));
      for (const { surveyKey, ...r } of batches.flat()) {
        const list = out.get(surveyKey);
        if (list) list.push(r);
        else out.set(surveyKey, [r]);
      }
      return out;
    },
    async deleteValidatedResponses(
      keys: readonly { txHash: string; responseIndex: number }[],
    ): Promise<void> {
      await db.batchWrite(
        keys.flatMap((k) => [
          query(
            "DELETE FROM validated_response WHERE tx_hash = ? AND response_index = ?",
            k.txHash,
            k.responseIndex,
          ),
          query(
            "DELETE FROM sealed_reveal WHERE tx_hash = ? AND response_index = ?",
            k.txHash,
            k.responseIndex,
          ),
        ]),
      );
    },
    async sealedReveals(
      surveyKey: string,
    ): Promise<Map<string, string | null>> {
      const rows = await db.all<{
        txHash: string;
        responseIndex: number;
        response: string | null;
      }>(
        query(
          `SELECT s.tx_hash AS txHash, s.response_index AS responseIndex,
                  s.response
           FROM sealed_reveal s
           JOIN validated_response v
             ON v.tx_hash = s.tx_hash AND v.response_index = s.response_index
           WHERE v.survey_key = ?`,
          surveyKey,
        ),
      );
      return new Map(
        rows.map((r) => [validationKey(r.txHash, r.responseIndex), r.response]),
      );
    },
    async putSealedReveals(rows: readonly SealedRevealRow[]): Promise<void> {
      await db.batchWrite(
        rows.map((r) =>
          query(
            `INSERT OR IGNORE INTO sealed_reveal
               (tx_hash, response_index, response)
             VALUES (?, ?, ?)`,
            r.txHash,
            r.responseIndex,
            r.response,
          ),
        ),
      );
    },

    async weightRows(epoch: number, role: number): Promise<WeightRow[]> {
      const rows = await db.all<
        Omit<WeightRow, "registered"> & { registered: number }
      >(
        query(
          `SELECT epoch, role, credential, weight, registered,
                  fetched_at AS fetchedAt
           FROM weight_snapshot WHERE epoch = ? AND role = ?`,
          epoch,
          role,
        ),
      );
      return rows.map((r) => ({ ...r, registered: r.registered !== 0 }));
    },
    async insertWeightRows(rows: readonly WeightRow[]): Promise<void> {
      await db.batchWrite(
        rows.map((r) =>
          query(
            `INSERT OR IGNORE INTO weight_snapshot
               (epoch, role, credential, weight, registered, fetched_at)
             VALUES (?, ?, ?, ?, ?, ?)`,
            r.epoch,
            r.role,
            r.credential,
            r.weight,
            bit(r.registered),
            r.fetchedAt,
          ),
        ),
      );
    },
    async epochTotal(epoch: number, role: number): Promise<string | null> {
      const row = await first<{ total: string }>(
        query(
          "SELECT total FROM epoch_totals WHERE epoch = ? AND role = ?",
          epoch,
          role,
        ),
      );
      return row?.total ?? null;
    },
    async putEpochTotal(
      epoch: number,
      role: number,
      total: string,
      endpoint: string,
      fetchedAt: number,
    ): Promise<void> {
      await write(
        query(
          `INSERT INTO epoch_totals (epoch, role, total, endpoint, fetched_at)
           VALUES (?, ?, ?, ?, ?)
           ON CONFLICT(epoch, role) DO UPDATE SET
             total = excluded.total,
             endpoint = excluded.endpoint,
             fetched_at = excluded.fetched_at`,
          epoch,
          role,
          total,
          endpoint,
          fetchedAt,
        ),
      );
    },

    async artifactBySurvey(surveyKey: string): Promise<ArtifactRow | null> {
      return first<ArtifactRow>(
        query(
          `SELECT ${ARTIFACT_COLUMNS} FROM tally_artifact WHERE survey_key = ?`,
          surveyKey,
        ),
      );
    },
    async artifactByHash(artifactHash: string): Promise<ArtifactRow | null> {
      return first<ArtifactRow>(
        query(
          `SELECT ${ARTIFACT_COLUMNS}
           FROM tally_artifact WHERE artifact_hash = ?`,
          artifactHash,
        ),
      );
    },
    async putArtifact(row: ArtifactRow): Promise<void> {
      await write(
        query(
          `INSERT OR IGNORE INTO tally_artifact
             (survey_key, end_epoch, artifact_hash, artifact, created_at)
           VALUES (?, ?, ?, ?, ?)`,
          row.surveyKey,
          row.endEpoch,
          row.artifactHash,
          row.artifact,
          row.createdAt,
        ),
      );
    },
    async putUntalliable(
      surveyKeys: readonly string[],
      decidedAt: number,
    ): Promise<void> {
      if (surveyKeys.length === 0) return;
      await db.batchWrite(putUntalliableSql(surveyKeys, decidedAt));
    },
    async cachedTxMetadata(
      txHashes: readonly string[],
    ): Promise<Map<string, unknown>> {
      const out = new Map<string, unknown>();
      if (txHashes.length === 0) return out;
      const batches = await db.batchAll<{ txHash: string; metadata: string }>(
        cachedByTxHashSql("tx_metadata_cache", "metadata", txHashes),
      );
      for (const r of batches.flat()) {
        out.set(r.txHash, parseKoiosJson(r.metadata));
      }
      return out;
    },
    async putTxMetadata(entries: ReadonlyMap<string, unknown>): Promise<void> {
      await db.batchWrite(
        [...entries].map(([hash, metadata]) =>
          query(
            `INSERT OR IGNORE INTO tx_metadata_cache (tx_hash, metadata)
             VALUES (?, ?)`,
            hash,
            stringifyKoiosJson(metadata),
          ),
        ),
      );
    },

    async cachedTxProofCbor(
      txHashes: readonly string[],
    ): Promise<Map<string, string>> {
      const out = new Map<string, string>();
      if (txHashes.length === 0) return out;
      const batches = await db.batchAll<{ txHash: string; cbor: string }>(
        cachedByTxHashSql("tx_proof_cache", "cbor", txHashes),
      );
      for (const r of batches.flat()) out.set(r.txHash, r.cbor);
      return out;
    },
    async putTxProofCbor(entries: ReadonlyMap<string, string>): Promise<void> {
      await db.batchWrite(
        [...entries].map(([hash, cbor]) =>
          query(
            "INSERT OR IGNORE INTO tx_proof_cache (tx_hash, cbor) VALUES (?, ?)",
            hash,
            cbor,
          ),
        ),
      );
    },
    async unclaimedTxProofHashes(
      minEndEpoch: number,
    ): Promise<readonly string[]> {
      const rows = await db.all<{ txHash: string }>(
        query(UNCLAIMED_TX_PROOF_HASHES, minEndEpoch, minEndEpoch),
      );
      return rows.map((r) => r.txHash);
    },
    async deleteTxProofCbor(txHashes: readonly string[]): Promise<void> {
      await db.batchWrite(
        txHashes.map((hash) =>
          query("DELETE FROM tx_proof_cache WHERE tx_hash = ?", hash),
        ),
      );
    },
    async cachedScriptLookups(
      scriptHashes: readonly string[],
    ): Promise<Map<string, BankedScriptLookup>> {
      const out = new Map<string, BankedScriptLookup>();
      if (scriptHashes.length === 0) return out;
      const batches = await db.batchAll<{
        scriptHash: string;
        script: string | null;
        epoch: number | null;
        misses: number;
        checkedAt: number;
      }>(cachedScriptLookupsSql(scriptHashes));
      for (const r of batches.flat())
        out.set(
          r.scriptHash,
          r.script === null
            ? { misses: r.misses, checkedAt: r.checkedAt }
            : {
                found: {
                  script: JSON.parse(r.script) as NativeScriptInfo,
                  epoch: r.epoch,
                },
              },
        );
      return out;
    },
    async putScriptLookups(
      found: ReadonlyMap<string, ResolvedNativeScript>,
      missed: readonly string[],
      at: number,
    ): Promise<void> {
      await db.batchWrite([
        ...[...found].map(([hash, f]) =>
          query(
            `INSERT INTO script_lookup_cache
               (script_hash, script, epoch, misses, checked_at)
             VALUES (?, ?, ?, 0, ?)
             ON CONFLICT(script_hash) DO UPDATE SET
               script = excluded.script,
               epoch = excluded.epoch,
               checked_at = excluded.checked_at
             WHERE script IS NULL`,
            hash,
            JSON.stringify(f.script),
            f.epoch,
            at,
          ),
        ),
        ...missed.map((hash) =>
          query(
            `INSERT INTO script_lookup_cache
               (script_hash, script, epoch, misses, checked_at)
             VALUES (?, NULL, NULL, 1, ?)
             ON CONFLICT(script_hash) DO UPDATE SET
               misses = misses + 1,
               checked_at = excluded.checked_at
             WHERE script IS NULL`,
            hash,
            at,
          ),
        ),
      ]);
    },
    async unclaimedScriptHashes(
      minEndEpoch: number,
    ): Promise<readonly string[]> {
      const rows = await db.all<{ scriptHash: string }>(
        query(UNCLAIMED_SCRIPT_HASHES, minEndEpoch, minEndEpoch),
      );
      return rows.map((r) => r.scriptHash);
    },
    async deleteScriptLookups(scriptHashes: readonly string[]): Promise<void> {
      await db.batchWrite(
        scriptHashes.map((hash) =>
          query("DELETE FROM script_lookup_cache WHERE script_hash = ?", hash),
        ),
      );
    },

    async cachedGovAnchors(
      hashes: readonly string[],
    ): Promise<Map<string, GovLinkDoc | null>> {
      // Full-table read filtered in JS: settlement prunes the bank to the
      // anchors of unsettled epochs, so it stays about the size of the request.
      const wanted = new Set(hashes);
      const rows = await db.all<{ hash: string; link: string }>(
        query("SELECT anchor_hash AS hash, link FROM gov_anchor"),
      );
      const out = new Map<string, GovLinkDoc | null>();
      for (const r of rows) {
        if (wanted.has(r.hash))
          out.set(r.hash, JSON.parse(r.link) as GovLinkDoc | null);
      }
      return out;
    },
    async putGovAnchors(
      entries: ReadonlyMap<string, GovLinkDoc | null>,
    ): Promise<void> {
      await db.batchWrite(
        [...entries].flatMap(([hash, link]) => [
          query(
            "INSERT OR IGNORE INTO gov_anchor (anchor_hash, link) VALUES (?, ?)",
            hash,
            JSON.stringify(link),
          ),
          query("DELETE FROM gov_anchor_miss WHERE anchor_hash = ?", hash),
        ]),
      );
    },
    async govAnchorMisses(
      hashes: readonly string[],
    ): Promise<Map<string, Misses>> {
      // Full-table read filtered in JS, like the bank: pruned with it.
      const wanted = new Set(hashes);
      const rows = await db.all<{ hash: string } & Misses>(
        query(
          `SELECT anchor_hash AS hash, misses, checked_at AS checkedAt
           FROM gov_anchor_miss`,
        ),
      );
      return new Map(
        rows
          .filter((r) => wanted.has(r.hash))
          .map((r) => [r.hash, { misses: r.misses, checkedAt: r.checkedAt }]),
      );
    },
    async putGovAnchorMisses(
      hashes: readonly string[],
      at: number,
    ): Promise<void> {
      await db.batchWrite(
        hashes.map((hash) =>
          query(
            `INSERT INTO gov_anchor_miss (anchor_hash, misses, checked_at)
             VALUES (?, 1, ?)
             ON CONFLICT(anchor_hash) DO UPDATE SET
               misses = misses + 1,
               checked_at = excluded.checked_at`,
            hash,
            at,
          ),
        ),
      );
    },
    async deleteGovAnchors(hashes: readonly string[]): Promise<void> {
      await db.batchWrite(
        hashes.flatMap((hash) => [
          query("DELETE FROM gov_anchor WHERE anchor_hash = ?", hash),
          query("DELETE FROM gov_anchor_miss WHERE anchor_hash = ?", hash),
        ]),
      );
    },
    async settledGovEpochs(
      expirations: readonly number[],
    ): Promise<Map<number, SettledGovEpoch>> {
      if (expirations.length === 0) return new Map();
      // Read from the lowest expiration asked about: the request is a
      // contiguous-ish horizon, so one bounded read beats chunked `IN (…)`
      // and never touches the settled archive below it.
      const wanted = new Set(expirations);
      const rows = await db.all<DbGovEpochRow>(
        query(
          `SELECT expiration, links, gave_up AS gaveUp, settled_at AS settledAt
           FROM gov_epoch WHERE expiration >= ?`,
          Math.min(...expirations),
        ),
      );
      return new Map(
        rows
          .filter((r) => wanted.has(r.expiration))
          .map((r) => [r.expiration, govEpochFromDb(r)]),
      );
    },
    async putSettledGovEpoch(row: SettledGovEpoch): Promise<void> {
      await write(
        query(
          `INSERT OR IGNORE INTO gov_epoch
             (expiration, links, gave_up, settled_at)
           VALUES (?, ?, ?, ?)`,
          row.expiration,
          JSON.stringify(row.links),
          JSON.stringify(row.gaveUp),
          row.settledAt,
        ),
      );
    },

    async appendHideDecision(d: HideDecision): Promise<void> {
      await write(
        query(
          `INSERT INTO hide_log (kind, key, action, case_id, at, decided_by)
           VALUES (?, ?, ?, ?, ?, ?)`,
          d.kind,
          d.key,
          d.action,
          d.caseId,
          d.at,
          d.decidedBy,
        ),
      );
    },
    async hideLog(): Promise<HideLogRow[]> {
      return db.all<HideLogRow>(query(HIDE_LOG_SELECT));
    },
    async hideLogSeq(): Promise<number> {
      return (await first<{ seq: number }>(query(HIDE_LOG_SEQ_SELECT)))!.seq;
    },
    async hideState(): Promise<{ seq: number; hidden: Hidden }> {
      const [seqRows, keyRows] = await db.batchAll([
        query(HIDE_LOG_SEQ_SELECT),
        query(HIDDEN_KEYS_SELECT),
      ]);
      const hidden = { survey: [], response: [], govAction: [] } as Record<
        HideKind,
        string[]
      >;
      for (const r of (keyRows ?? []) as { kind: HideKind; key: string }[])
        hidden[r.kind].push(r.key);
      return { seq: (seqRows![0] as { seq: number }).seq, hidden };
    },
    async stampHideChange(generation, change): Promise<void> {
      await db.batchWrite(
        hideChangeSql(
          generation,
          change.hiddenSurveys,
          change.shownSurveys,
          change.govActions,
        ),
      );
    },

    async surveysToClassify(c, nowSec, limit): Promise<SurveyToClassify[]> {
      return db.all<SurveyToClassify>(
        query(SURVEYS_TO_CLASSIFY, c.provider, c.model, nowSec, limit),
      );
    },
    async responsesToClassify(c, nowSec, limit): Promise<ResponseToClassify[]> {
      return db.all<ResponseToClassify>(
        query(RESPONSES_TO_CLASSIFY, c.provider, c.model, nowSec, limit),
      );
    },
    async putModerationRun(c, run: ModerationRunInput): Promise<void> {
      await db.batchWrite([
        query(
          PUT_MODERATION_RUN,
          c.provider,
          c.model,
          run.startedAt,
          run.durationMs,
          run.classified,
          run.hidden,
          run.failed,
          run.cost,
          run.stopped,
        ),
        query(
          "DELETE FROM moderation_run WHERE started_at < ?",
          run.startedAt - OPERATIONAL_RETENTION_SECONDS,
        ),
      ]);
    },
    async lastModerationRun(): Promise<ModerationRunRow | null> {
      return (
        (await first<ModerationRunRow>(
          query(
            `SELECT ${MODERATION_RUN_COLUMNS} FROM moderation_run
             ORDER BY started_at DESC LIMIT 1`,
          ),
        )) ?? null
      );
    },
    async moderationTotalsSince(sinceUnix): Promise<ModerationTotals> {
      return (await first<ModerationTotals>(
        query(
          `SELECT COUNT(*) AS runs,
                  COALESCE(SUM(classified), 0) AS classified,
                  COALESCE(SUM(hidden), 0) AS hidden,
                  COALESCE(SUM(failed), 0) AS failed,
                  COALESCE(SUM(stopped = 'classifier failed'), 0)
                    AS classifierFailures,
                  COALESCE(SUM(cost), 0) AS cost
           FROM moderation_run WHERE started_at >= ?`,
          sinceUnix,
        ),
      ))!;
    },
    async documentsToFetch(nowSec, limit) {
      return db.all<Pick<SurveyToClassify, "key" | "record" | "misses">>(
        query(
          `SELECT s.survey_key AS key, s.record, COALESCE(m.misses, 0) AS misses
         FROM survey_index s ${CONTENT_JOIN}
         LEFT JOIN moderation_miss m ON m.kind = 'document' AND m.key = s.survey_key
         WHERE c.survey_key IS NULL AND json_extract(s.record, '$.definition.contentAnchor') IS NOT NULL
           AND (m.key IS NULL OR m.retry_at <= ?)
         ORDER BY s.slot, s.survey_key LIMIT ?`,
          nowSec,
          limit,
        ),
      );
    },
    async confirmFallback(id) {
      await write(
        query("UPDATE moderation_verdict SET provisional = 0 WHERE id = ?", id),
      );
    },
    async putSurveyContent(surveyKey, document): Promise<void> {
      await db.batchWrite([
        query(
          "INSERT OR IGNORE INTO survey_content (survey_key, document) VALUES (?, ?)",
          surveyKey,
          document,
        ),
        query(
          "DELETE FROM moderation_miss WHERE kind = 'document' AND key = ?",
          surveyKey,
        ),
      ]);
    },
    async putVerdict(
      v: ModerationVerdictRow,
      hide,
      context = "complete",
    ): Promise<boolean> {
      const changed = await db.batchWrite([
        query(
          `INSERT INTO moderation_verdict
             (id, kind, key, provider, model, scores, top, threshold, cost, at, provisional)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          v.id,
          v.kind,
          v.key,
          v.provider,
          v.model,
          v.scores,
          v.top,
          v.threshold,
          v.cost,
          v.at,
          Number(context === "fallback"),
        ),
        query(
          "DELETE FROM moderation_miss WHERE kind = ? AND key = ?",
          v.kind,
          v.key,
        ),
        ...(hide || context === "recovered"
          ? [
              query(
                CLASSIFIER_DECISION,
                v.kind,
                v.key,
                v.id,
                v.at,
                hide ? "hide" : "unhide",
              ),
            ]
          : []),
      ]);
      return hide && changed[2] === 1;
    },
    async putModerationMiss(m: ModerationMiss): Promise<void> {
      await write(
        query(
          `INSERT INTO moderation_miss
             (kind, key, misses, checked_at, retry_at, error)
           VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT (kind, key) DO UPDATE SET
             misses = excluded.misses, checked_at = excluded.checked_at,
             retry_at = excluded.retry_at, error = excluded.error`,
          m.kind,
          m.key,
          m.misses,
          m.checkedAt,
          m.retryAt,
          m.error,
        ),
      );
    },

    async publishSnapshotMeta(meta: SnapshotMeta): Promise<void> {
      await write(snapshotMetaUpsertSql(meta));
    },
    async snapshotMeta(): Promise<SnapshotMeta | null> {
      const row = await first<{
        tip: string;
        incomplete: number;
        fetchedAt: number;
        listCounts: string | null;
        settling: string | null;
        hidden: string;
        hideSeq: number;
      }>(query(SNAPSHOT_META_SELECT));
      if (!row) return null;
      return { ...row, incomplete: row.incomplete !== 0 };
    },
    async surveyBundle(
      surveyKey: string,
      page: { cursor: ResponseCursor | null; limit: number },
    ): Promise<SurveyBundleRows | null> {
      const [surveys, responses] = await db.batchAll([
        query(SURVEY_BUNDLE_SELECT, surveyKey),
        responsesForSurveyPageSql(surveyKey, page.cursor, page.limit),
      ]);
      const row = surveys?.[0] as
        { record: string; cancellations: string; govLinks: string } | undefined;
      if (!row) return null;
      return {
        ...row,
        responses: ((responses ?? []) as DbResponseRow[]).map(
          responseRowFromDb,
        ),
      };
    },
    async respondedSurveyKeys(
      credentials: readonly string[],
    ): Promise<string[]> {
      if (credentials.length === 0) return [];
      const rows = await db.all<{ surveyKey: string }>(
        respondedSql(credentials),
      );
      return rows.map((r) => r.surveyKey);
    },
    async responsesByTx(txHash: string): Promise<StoredResponse[]> {
      return db.all<StoredResponse>(query(RESPONSES_BY_TX_SELECT, txHash));
    },
    async surveyIndexPage(
      q: SurveyPageQuery,
    ): Promise<(SurveyIndexRow & { bucket: number })[]> {
      const rows = await db.all<DbSurveyIndexRow>(surveyPageSql(q));
      return rows.map(surveyIndexRowFromDb);
    },
    async surveySectionHeads(q) {
      const rows = await db.all<
        DbSurveyRow & { bucket: number; sortKey: number; total: number }
      >(surveySectionHeadsSql(q));
      return rows.map((r) => ({
        ...surveyRowFromDb(r),
        bucket: r.bucket,
        sortKey: r.sortKey,
        total: r.total,
      }));
    },
    async surveySectionPage(q, cursor) {
      const rows = await db.all<
        DbSurveyRow & { bucket: number; sortKey: number }
      >(surveySectionPageSql(q, cursor));
      return rows.map((r) => ({
        ...surveyRowFromDb(r),
        bucket: r.bucket,
        sortKey: r.sortKey,
      }));
    },
    async surveyIndexCounts(
      tipEpoch: number,
      credentials: readonly string[],
      searchTerms: readonly string[],
      hidden: readonly string[],
    ): Promise<SurveyListCounts> {
      const row = await first<Record<string, number>>(
        surveyCountsSql(tipEpoch, credentials, searchTerms, hidden),
      );
      return countsFromDb(row ?? {});
    },
    async ownedSurveyCount(
      credentials: readonly string[],
      hidden: readonly string[],
    ): Promise<number> {
      const row = await first<{ n: number }>(
        ownedCountSql(credentials, hidden),
      );
      return row?.n ?? 0;
    },
    async scanState(): Promise<BankedScan> {
      return bankedScanFromDb(
        await first<DbScanStateRow>(query(SCAN_STATE_SELECT)),
      );
    },
    async putScanState(state: ScanState): Promise<void> {
      await write(
        query(
          SCAN_STATE_UPSERT,
          state.cursor?.slot ?? null,
          state.cursor?.txHash ?? null,
          bit(state.caughtUp),
          state.generation,
          state.trickle?.slot ?? null,
          state.trickle?.txHash ?? null,
          state.network,
        ),
      );
    },
    async putSettlementFloor(expiration: number): Promise<void> {
      await write(query(SETTLEMENT_FLOOR_UPDATE, expiration));
    },
    async putFinalizationFloor(endEpoch: number): Promise<void> {
      await write(query(FINALIZATION_FLOOR_UPDATE, endEpoch));
    },
    async putFinalThroughEpoch(epoch: number): Promise<void> {
      await write(query(FINAL_THROUGH_EPOCH_UPDATE, epoch));
    },
    async reconcileSegment(
      range: SlotRange | null,
      surveys: readonly SurveyIndexRow[],
      responses: readonly ResponseRow[],
      cancellations: readonly CancellationRow[],
      banks: readonly ResponseCountBank[],
      generation: number,
    ): Promise<number> {
      const program = segmentReconciliationSql(
        range,
        surveys,
        responses,
        cancellations,
        banks,
        generation,
      );
      const changes = await db.batchWrite(program.map((s) => s.query));
      return changes.reduce((n, c, i) => (program[i]!.rowWrite ? n + c : n), 0);
    },
    async surveyChanges(
      cursor: ChangesCursor,
      publishedAt: number,
      limit: number,
      hidden: readonly string[],
    ): Promise<SurveyChanges> {
      const [rows, removed] = await db.batchAll([
        changedSurveysSql(cursor.rows, publishedAt, limit, hidden),
        removedSurveysSql(cursor.removed, publishedAt, limit, hidden),
      ]);
      return {
        rows: ((rows ?? []) as (DbSurveyRow & { changedAt: number })[]).map(
          (r) => ({ ...surveyRowFromDb(r), changedAt: r.changedAt }),
        ),
        removed: (removed ?? []) as SurveyChanges["removed"],
      };
    },
    async surveyRowsByKeys(keys: readonly string[]): Promise<SurveyIndexRow[]> {
      if (keys.length === 0) return [];
      const batches = await db.batchAll<DbSurveyRow>(surveysByKeysSql(keys));
      return batches.flat().map(surveyRowFromDb);
    },
    async responseRowsForSurveys(
      surveyKeys: readonly string[],
    ): Promise<ResponseRow[]> {
      if (surveyKeys.length === 0) return [];
      const batches = await db.batchAll<DbResponseRow>(
        responsesBySurveysSql(surveyKeys),
      );
      return batches.flat().map(responseRowFromDb);
    },
    async responseIdentitiesFrom(
      requests: readonly { surveyKey: string; fromSlot: number }[],
    ): Promise<ResponseIdentity[]> {
      if (requests.length === 0) return [];
      const batches = await db.batchAll<
        Omit<ResponseIdentity, "countable"> & { countable: number }
      >(responseIdentitiesSql(requests));
      return batches
        .flat()
        .map((r) => ({ ...r, countable: r.countable !== 0 }));
    },
    async settledResponseKeys(
      requests: readonly {
        surveyKey: string;
        belowSlot: number;
        keys: readonly { role: number; credential: string }[];
      }[],
    ): Promise<Map<string, Map<string, SettledIdentity>>> {
      const out = new Map<string, Map<string, SettledIdentity>>();
      const asked = requests.filter((r) => r.keys.length > 0);
      if (asked.length === 0) return out;
      const batches = await db.batchAll<{
        key: string;
        countable: number;
        counted: number;
      }>(settledResponseKeysSql(asked));
      asked.forEach((request, i) => {
        out.set(
          request.surveyKey,
          new Map(
            (batches[i] ?? []).map((row) => {
              const [role, credential] = JSON.parse(row.key) as [
                number,
                string,
              ];
              return [
                responseIdentityKey(role, credential),
                { countable: row.countable !== 0, counted: row.counted !== 0 },
              ];
            }),
          ),
        );
      });
      return out;
    },
    async sweepInputs(
      range: SlotRange | null,
      linkHorizon: number | null,
      tipEpoch: number,
    ): Promise<SweepInputs> {
      const wanted = [
        range && query(SURVEYS_IN_SLOT_RANGE, range.fromSlot, range.toSlot),
        range && query(RESPONSES_IN_SLOT_RANGE, range.fromSlot, range.toSlot),
        range &&
          query(CANCELLATIONS_IN_SLOT_RANGE, range.fromSlot, range.toSlot),
        linkHorizon === null
          ? null
          : query(SURVEY_GOV_LINKS_SELECT, linkHorizon),
        query(STALE_CANCELLED_SURVEYS, tipEpoch),
        query(STALE_REFUTED_SURVEYS),
      ];
      const batches = await db.batchAll(
        wanted.filter((q): q is SqlQuery => q !== null),
      );
      const [surveys, responses, cancellations, links, stale, staleRefuted] =
        wanted.map((q) => (q === null ? [] : batches.shift()!));
      return {
        surveys: (surveys as { surveyKey: string }[]).map((r) => r.surveyKey),
        responses: responses as StoredResponse[],
        cancellations: cancellations as CancellationRow[],
        govLinks: new Map(
          (links as { surveyKey: string; govLinks: string }[]).map((r) => [
            r.surveyKey,
            JSON.parse(r.govLinks) as GovLink[],
          ]),
        ),
        staleCancelled: (stale as { surveyKey: string }[]).map(
          (r) => r.surveyKey,
        ),
        staleRefuted: (staleRefuted as { surveyKey: string }[]).map(
          (r) => r.surveyKey,
        ),
      };
    },
    async touchedRows(surveyKeys: readonly string[]): Promise<TouchedRows> {
      const finalStates: FinalStates = new Map();
      if (surveyKeys.length === 0)
        return {
          surveys: [],
          cancellations: [],
          banks: new Map(),
          finalStates,
        };
      const parts = [
        surveysByKeysSql(surveyKeys),
        cancellationsBySurveysSql(surveyKeys),
        responseCountBanksSql(surveyKeys),
        artifactStatesSql(surveyKeys),
        untalliableKeysSql(surveyKeys),
      ];
      const batches = await db.batchAll(parts.flat());
      const [surveys, cancellations, banks, artifactRows, untalliableRows] =
        parts.map((p) => batches.splice(0, p.length).flat());
      for (const r of untalliableRows as { surveyKey: string }[]) {
        finalStates.set(r.surveyKey, { state: "untalliable" });
      }
      // After the untalliable read: an artifact, should both somehow exist,
      // is the stronger claim — it is content-addressed and served.
      for (const r of artifactRows as {
        surveyKey: string;
        artifactHash: string;
        cancelled: number;
      }[]) {
        finalStates.set(r.surveyKey, {
          state: r.cancelled ? "cancelled" : "finalized",
          artifactHash: r.artifactHash,
        });
      }
      return {
        surveys: (surveys as DbSurveyRow[]).map(surveyRowFromDb),
        cancellations: cancellations as CancellationRow[],
        banks: new Map(
          (
            banks as (Omit<ResponseCountBank, "settledByRole"> & {
              settledByRole: string;
            })[]
          ).map((b) => [
            b.surveyKey,
            {
              ...b,
              settledByRole: JSON.parse(b.settledByRole) as Record<
                string,
                number
              >,
            },
          ]),
        ),
        finalStates,
      };
    },
    async markFinalStates(
      entries: readonly FinalStateEntry[],
      generation: number,
    ): Promise<number> {
      if (entries.length === 0) return 0;
      const changes = await db.batchWrite(
        markFinalStatesSql([...entries], generation),
      );
      return changes.reduce((n, c) => n + c, 0);
    },
    async surveyEndEpochs(minEndEpoch: number): Promise<number[]> {
      const rows = await db.all<{ endEpoch: number }>(
        query(SURVEY_END_EPOCHS, minEndEpoch),
      );
      return rows.map((r) => r.endEpoch);
    },
    async unfinalizedClosedSurveyRows(
      floorEpoch: number,
      tipEpoch: number,
    ): Promise<SurveyIndexRow[]> {
      const rows = await db.all<DbSurveyRow>(
        query(UNFINALIZED_CLOSED_SURVEYS, floorEpoch, tipEpoch, floorEpoch),
      );
      return rows.map(surveyRowFromDb);
    },

    async putRefreshRun(row: RefreshRunInput): Promise<void> {
      await db.batchWrite([
        query(
          `INSERT OR REPLACE INTO refresh_run
             (started_at, duration_ms, cpu_ms, db_round_trips,
              upstream_requests, koios_calls, ok, error, gov_links_ok,
              incomplete, surveys, responses, payload_bytes, validation_backlog)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
                   (SELECT COUNT(*) FROM validated_response WHERE ${INCOMPLETE}))`,
          row.startedAt,
          row.durationMs,
          row.cpuMs,
          row.dbRoundTrips,
          row.upstreamRequests,
          row.koiosCalls,
          bit(row.ok),
          row.error,
          bit(row.govLinksOk),
          bit(row.incomplete),
          row.surveys,
          row.responses,
          row.payloadBytes,
        ),
        query(
          "DELETE FROM refresh_run WHERE started_at < ?",
          row.startedAt - OPERATIONAL_RETENTION_SECONDS,
        ),
      ]);
    },
    async lastRefreshRun(): Promise<RefreshRunRow | null> {
      const row = await first<DbRefreshRunRow>(
        query(
          `SELECT ${REFRESH_RUN_COLUMNS} FROM refresh_run
           ORDER BY started_at DESC LIMIT 1`,
        ),
      );
      if (!row) return null;
      return {
        ...row,
        ok: row.ok !== 0,
        govLinksOk: row.govLinksOk !== 0,
        incomplete: row.incomplete !== 0,
      };
    },
    async refreshTotalsSince(sinceUnix: number): Promise<RefreshTotals> {
      const row = await first<RefreshTotals>(
        query(
          `SELECT COUNT(*) AS runs, COALESCE(SUM(ok = 0), 0) AS failures,
                  COALESCE(MAX(duration_ms), 0) AS maxRunMs,
                  COALESCE(SUM(duration_ms), 0) AS refreshMs,
                  COALESCE(SUM(cpu_ms), 0) AS refreshCpuMs
           FROM refresh_run WHERE started_at >= ?`,
          sinceUnix,
        ),
      );
      return (
        row ?? {
          runs: 0,
          failures: 0,
          maxRunMs: 0,
          refreshMs: 0,
          refreshCpuMs: 0,
        }
      );
    },
    async addUpstreamCalls(
      nowSec: number,
      calls: UpstreamCalls,
    ): Promise<void> {
      const bucket = tallyBucket(nowSec);
      await db.batchWrite(
        UPSTREAM_KINDS.filter((kind) => calls[kind]).map((kind) =>
          query(
            `INSERT INTO upstream_tally (bucket, kind, calls) VALUES (?, ?, ?)
             ON CONFLICT (bucket, kind) DO UPDATE
               SET calls = calls + excluded.calls`,
            bucket,
            kind,
            calls[kind],
          ),
        ),
      );
    },
    async upstreamTotalsSince(sinceUnix: number): Promise<UpstreamTotals> {
      return upstreamTotalsFrom(
        await db.all<{ kind: string; calls: number }>(
          query(
            `SELECT kind, SUM(calls) AS calls FROM upstream_tally
             WHERE bucket >= ? GROUP BY kind`,
            tallyBucket(sinceUnix),
          ),
        ),
      );
    },
    async pruneUpstreamTally(beforeUnix: number): Promise<void> {
      await write(
        query(
          "DELETE FROM upstream_tally WHERE bucket < ?",
          tallyBucket(beforeUnix),
        ),
      );
    },
    roundTrips: () => roundTrips,

    async acquireLease(name, nowSec, ttlSeconds): Promise<string | null> {
      const holder = crypto.randomUUID();
      const rows = await db.all<{ holder: string }>(
        query(leaseAcquire(name), holder, nowSec + ttlSeconds, nowSec),
      );
      return rows.length > 0 ? holder : null;
    },
    async releaseLease(name, token): Promise<void> {
      await write(query(leaseRelease(name), token));
    },

    close() {
      db.close();
    },
  };
}
