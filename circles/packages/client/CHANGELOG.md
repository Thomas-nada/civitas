# Changelog

All notable changes to the `cardano-tessera-client` package are documented
here. The HTTP contract it speaks has its own version (`API_VERSION`) and its
own changelog, `backend/server/CHANGELOG.md` in the Tessera repository; a
contract change reaches this package as a new `API_VERSION` and a line here.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).
This package follows [Semantic Versioning](https://semver.org/spec/v2.0.0.html);
while `< 1.0.0`, breaking changes bump the **minor** version.

## [Unreleased]

Speaks contract `2.5`, which adds the deployment’s public moderation status route.

### Added

- `SurveyUnavailableError` (status `451`), thrown by `bundle` and
  `wholeBundle` for a hidden survey.
- `SurveyBundlePayload.redactions`: a page's hidden responses, merged across
  pages by `collectSurveyBundle`.

## [0.7.0] - 2026-11-09

Speaks contract `2.3`.

### Added

- `DEFAULT_CLOSED_SECTION_LIMIT` (5): rows per closed section of a `sections`
  answer when `limit` is not given. `DEFAULT_SECTION_LIMIT` (10) is now the
  open sections' default only.

### Changed

- **Breaking:** the `cip-179` peer is `^0.7.0` (was `^0.6.1`), the release
  whose `@evolution-sdk/evolution` peer is `^0.8.0`.

## [0.6.0] - 2026-11-04

Speaks contract `2.2`.

### Added

- `BackendHealth` carries the refresh cost: `lastRefresh.cpuMs`,
  `lastRefresh.dbRoundTrips`, `last24h.maxRunMs`, `last24h.refreshMs`,
  `last24h.refreshCpuMs`, and `quotas.refreshSecondsPerRun`.

### Removed

- **Breaking:** `BackendHealth.quotas.subrequestsPerInvocation`. `health()` of
  an earlier client throws against a `2.2` backend, which no longer sends it.

## [0.5.0] - 2026-10-21

Speaks contract `2.1`.

### Added

- `SurveyListParams.sections`: page each Explore section on its own, the
  backend's `sections` selection. Its first answer carries
  `SurveyListPayload.sections`, each section's keys, total and `nextCursor`.
  With `SURVEY_SECTIONS`, `SurveySection`, `SurveySectionHead` and
  `DEFAULT_SECTION_LIMIT` (10 rows per section).

### Changed

- `SURVEY_KEY_RE` is re-exported from `cip-179/domain`, where the survey key
  form now lives beside `refKey` and `parseRefKey`; same value, same export.
- The `cip-179` peer dependency is `^0.6.1`.

## [0.4.0] - 2026-09-25

Speaks contract `2.1`.

### Added

- `SurveyListPayload.settling`, decoded by every list selection: the epoch
  whose end is not final yet, so whose surveys have no `finalState` yet.
- `SECURITY_PARAM` (`k` per network), `ACTIVE_SLOTS_COEFF` (`f`),
  `stabilityWindowSlots` (`3k / f`) and the `Settling` type: how far the end
  of the epoch before the tip's is from `k` blocks deep.
- `firstSlot` and its inverse `epochOfShelleySlot`: the calendar in slots,
  for the Shelley era.

### Changed

- **Breaking:** an artifact's electorate totals move, following `cip-179`,
  from `tally.perRole[].total` to the new required `info.perRole`, outside
  the hash; `decodeArtifact` refuses a body without `info`.
- **Breaking:** an artifact's `rulesetHash` moves, following `cip-179`, from
  `tally` to `provenance`, outside the hash.
- Neither artifact change bumps the contract's major: the backend re-emits
  every stored artifact in the new shape at once, and no consumer but
  Tessera's own app read an ended survey's artifact.
- The `cip-179` peer dependency is `^0.6.0`.

## [0.3.0] - 2026-09-15

Speaks contract `2.0`.

### Changed

- **Breaking:** a points question's `budget` and a points answer's `points`
  decode as `bigint`, following `cip-179`, and `API_VERSION` is `2.0`, so the
  client refuses a `1.x` backend.
- **Breaking:** a sealed artifact's responders carry no `answers`, and
  `ArtifactResponder` follows `cip-179` in dropping the field.

## [0.2.0] - 2026-09-07

Speaks contract `1.2`.

### Added

- `changesSince(sinceUnix, limit?)` — `GET /api/surveys?since=`, the change
  selection from an instant the caller names: everything stamped strictly
  after it, rows and removals alike. A consumer that knows when it last ran
  bootstraps from that date instead of walking the list, then follows
  `changes` with the ordinary `nextCursor` it gets back. A non-integer or
  negative instant is a `RangeError` before any request.

### Changed

- `SurveyChangesPayload.nextCursor` is `string`, not `string | null`, and the
  payload no longer carries `resync`: the backend keeps tombstones for the
  life of the corpus, so no position is unanswerable and a delta always
  continues. `decodeSurveyChanges` rejects a null `nextCursor`. Consumers that
  branched on either can delete those branches; nothing else changes.

## [0.1.0] - 2026-09-04

First release, speaking contract `1.1`.

- The payload types of every route (`SurveyListPayload`,
  `SurveyChangesPayload`, `SurveyBundlePayload`, `SurveyFinalState`, `BackendHealth`,
  `BackendLiveness`, `RespondedPayload`, `TxResponsesPayload`), the list's
  filter, counts and parameters, and the contract's constants: `API_VERSION`
  with `apiMajor`, `SURVEY_KEY_RE`, `DEFAULT_PAGE_LIMIT`, `MAX_PAGE_LIMIT`,
  `MAX_CREDENTIALS`, `MAX_TX_STATUS_HASHES`.
- `createTesseraClient({ baseUrl, network?, fetch?, timeoutMs? })` with one
  method per route — `liveness`, `health`, `surveys`, `surveysByRefs`,
  `changes`, `bundle`, `wholeBundle`, `responded`, `responsesByTx`, `artifact`,
  `artifactByHash`, `tip`, `txStatus`, `pparams` — decoding bodies into
  `cip-179` types, refusing malformed input with a `RangeError` before any
  request, answering the backend's not-ready state as `{ ready: false }`,
  and refusing a backend on another network or another contract major on the
  first snapshot read.
- The envelope decoders (`decodeSurveyList`, `decodeSurveyChanges`,
  `decodeSurveyBundle`, …), for a
  body obtained by other means; a shape error is a `Cip179DecodeError`
  naming the field.
- `collectSurveyBundle` and `MAX_BUNDLE_RESYNCS`, the paged-bundle collector
  with its restart rule.
- `NETWORKS`, `parseNetwork`, `SECONDS_PER_EPOCH`, `EPOCH_ZERO_UNIX` and
  `currentEpoch(network)`, the epoch a host passes to `<tessera-respond>` as
  `tipEpoch`.
