-- Automated moderation: a classifier scores each survey and response, and one
-- whose top score reaches the threshold is hidden through hide_log
-- (ARCHITECTURE.md §11). Every table here stays empty until it is enabled.

-- One row per item classified under one provider (its name carries the
-- policy version) and model, written as the verdict arrives. A change of
-- either is a new pair, so every item is classified again under it.
CREATE TABLE moderation_verdict (
  -- Generated, never derived from the key: an automated hide's case id, and
  -- case ids are printed in public workflow logs.
  id        TEXT    PRIMARY KEY,
  kind      TEXT    NOT NULL CHECK (kind IN ('survey', 'response')),
  key       TEXT    NOT NULL,     -- as in hide_log
  provider  TEXT    NOT NULL,
  model     TEXT    NOT NULL,
  -- JSON category -> score in [0, 1]; NULL when the item has no free text,
  -- so nothing was sent.
  scores    TEXT,
  top       REAL    NOT NULL,
  threshold REAL    NOT NULL,     -- in force when it was scored
  cost      REAL,                 -- US dollars, when the provider bills
  at        INTEGER NOT NULL,     -- unix seconds
  -- 1 when judged on fallback text while the survey's content document was
  -- unavailable. Once the document arrives the row is confirmed if the text
  -- is unchanged, else the item is judged again and this row stays the case
  -- record for any hide it caused.
  provisional INTEGER NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX moderation_verdict_item
  ON moderation_verdict (kind, key, provider, model, provisional);

-- An item or content document whose last attempt failed, retried on the
-- capped backoff of backoff.ts: never given up, so a recovered provider or
-- document is always reached. The item stays shown meanwhile. The row goes
-- when the attempt succeeds.
CREATE TABLE moderation_miss (
  kind       TEXT    NOT NULL,     -- 'survey' | 'response' | 'document'
  key        TEXT    NOT NULL,
  misses     INTEGER NOT NULL,
  checked_at INTEGER NOT NULL,
  retry_at   INTEGER NOT NULL,
  error      TEXT    NOT NULL,
  PRIMARY KEY (kind, key)
);

-- A survey's content-anchor document, hash-verified once and kept: the
-- definition pins the hash, so the document never changes, and its
-- responses are rendered against it as they arrive.
CREATE TABLE survey_content (
  survey_key TEXT PRIMARY KEY,
  document   TEXT NOT NULL      -- JSON
);

-- Who decided: an operator through the hide script, or the classifier. An
-- operator decision on a key stands; the classifier never adds to it.
ALTER TABLE hide_log ADD COLUMN decided_by TEXT NOT NULL DEFAULT 'operator'
  CHECK (decided_by IN ('operator', 'classifier'));

-- The moderation run's lease, the shape of refresh_lease (0008): two runs
-- at once would classify, and pay for, the same items twice.
CREATE TABLE moderation_lease (
  id         INTEGER PRIMARY KEY CHECK (id = 1),
  holder     TEXT    NOT NULL,
  expires_at INTEGER NOT NULL
);

-- One row per moderation pass: what it did, how it stopped, and the backlog
-- counted when it wrote the row, so the status page reads one row instead of
-- the archive. The writer prunes rows past the operational retention.
CREATE TABLE moderation_run (
  started_at             INTEGER PRIMARY KEY,  -- unix seconds
  duration_ms            INTEGER NOT NULL,
  classified             INTEGER NOT NULL,
  hidden                 INTEGER NOT NULL,
  failed                 INTEGER NOT NULL,
  cost                   REAL    NOT NULL,     -- US dollars
  -- 'deadline' | 'classifier failed' when the pass stopped short, else NULL.
  stopped                TEXT,
  unclassified_surveys   INTEGER NOT NULL,
  unclassified_responses INTEGER NOT NULL,
  retrying               INTEGER NOT NULL
);

-- Limits the content-document scan to surveys with anchors.
CREATE INDEX survey_index_moderation_anchor ON survey_index (slot, survey_key)
  WHERE json_extract(record, '$.definition.contentAnchor') IS NOT NULL;
