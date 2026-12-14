# Operator runbook

This runbook checks and maintains one Tessera backend per Cardano network. The
preprod deployment is the interoperability target.

## Set up a network

Each network is one Turso database and two Vercel projects, backend and app,
named after it (`<net>` is `preview`, `preprod` or `mainnet`).

1. **Turso:** create the database `tessera-cache-<net>` in `aws-eu-west-1`,
   next to the functions' `dub1` region, and turn on its delete protection.
   Create a read-write token for it. It starts empty: the first refreshes
   rebuild it from the chain.
2. **Vercel:** create the project `tessera-backend-<net>` without a Git
   repository, with Deployment Protection off. Set these Production variables:
   `TURSO_DATABASE_URL`, `TURSO_AUTH_TOKEN`, `CRON_SECRET` (a long random
   string), `KOIOS_TOKEN`, and optionally `KOIOS_PASSTHROUGH_TOKEN`,
   `KOIOS_DAILY_LIMIT`, `SINCE` and `TYPESAFE_API_KEY` (Automated moderation). Leave `NETWORK` and `GIT_COMMIT` out: the
   build bakes both in. Create the app's project `tessera-<net>` the same way,
   with the variables listed in `frontend/app/README.md`.
   Create one Vercel token per project, scoped to that project.
3. **GitHub:** the network's environment is `production` for mainnet and
   `testnets` for preview and preprod. `testnets` accepts any branch;
   `production` accepts `main` only. In it, set the
   secrets `VERCEL_TOKEN_BACKEND_<NET>`, `VERCEL_TOKEN_APP_<NET>` and
   `TURSO_AUTH_TOKEN_<NET>`, and the variables `VERCEL_PROJECT_ID_BACKEND_<NET>`,
   `VERCEL_PROJECT_ID_APP_<NET>`, `TURSO_DATABASE_URL_<NET>` and
   `VERCEL_ORG_ID` (upper case `<NET>`).

A merge to `main` then migrates the database and deploys the backend, then the
app, on every network. A manual run deploys the networks it is given, from the
branch it runs on.

To try a PR on a testnet, forks included, someone with write access comments
`/deploy preview` or `/deploy preprod` on it; the command is the approval, and
anyone else's is ignored. The PR's head at that moment is deployed, and its
`deploy/<network>` status in the PR's checks follows the run. That commit
then replaces the
testnet's deployment, migrations included, until the next deploy from `main`.
The command runs `main`'s workflow, so a change to the workflow itself is
tried with a manual run from its branch instead.

If a PR leaves the database in a state `main` cannot run on, empty the
database and run the workflow from `main`: the refreshes rebuild it from the
chain. The PR's code runs with the testnet's credentials, so read it,
`package.json` and lockfile included, before commenting, and rotate them if it
may have leaked them.

By hand, from `backend/server`:

```sh
vercel link --project tessera-backend-<net>
NETWORK=<net> pnpm build:vercel
TURSO_DATABASE_URL=… TURSO_AUTH_TOKEN=… pnpm migrate
vercel deploy --prebuilt --prod
```

After the first deploy, the project's Cron Jobs settings must list
`/cron/refresh` every three minutes and `/cron/moderate` every five, and both
routes must refuse a caller without the secret:

```sh
curl -s -o /dev/null -w "%{http_code}\n" "$BACKEND_URL/cron/refresh"    # 401
curl -s -o /dev/null -w "%{http_code}\n" "$BACKEND_URL/cron/moderate"   # 401
```

## Verify the deployment

Set the backend's origin, without a trailing path:

```sh
BACKEND_URL=https://<backend-origin>
curl --fail --silent --show-error "$BACKEND_URL/health"
curl --fail --silent --show-error "$BACKEND_URL/api/health"
```

`/api/health` must name the network you expect and report the commit you just
deployed in `commit`.

`/health` must return `{"ok":true,"network":"preprod"}`. Then wait for the
walker to reach the tip: a database with no banked cursor starts at the `SINCE`
floor and integrates a bounded number of listing pages per run, so the first
corpus is assembled over as many three-minute crons as the history needs — one
per ~800 label-17 transactions. Until it arrives, every run records
`incomplete: true` and nothing finalizes. `/api/health` must report
`network: "preprod"`, a non-null `snapshot`, a latest refresh that is `ok` and
no longer `incomplete`, and `validationBacklog: 0`. `scan` reports where the
walker stands while you wait. The following check enforces those gates:

```sh
BACKEND_URL="$BACKEND_URL" node --input-type=module <<'NODE'
const origin = process.env.BACKEND_URL;
const identity = await fetch(`${origin}/health`).then((r) => r.json());
const health = await fetch(`${origin}/api/health`).then((r) => r.json());
if (identity.ok !== true || identity.network !== "preprod")
  throw new Error(`wrong backend identity: ${JSON.stringify(identity)}`);
if (
  health.network !== "preprod" ||
  health.snapshot === null ||
  health.lastRefresh?.ok !== true ||
  health.lastRefresh?.incomplete === true ||
  health.validationBacklog !== 0
)
  throw new Error(`preprod is not ready: ${JSON.stringify(health)}`);
console.log(JSON.stringify({ identity, health }, null, 2));
NODE
```

**A check that does not pass has two very different meanings**, and the
`incomplete` gate cannot tell them apart on its own: the walker is still working
through history, or it is stuck and will never finish. `scan` in the same
response separates them — run the check twice, a cron or more apart, and compare:

| `scan`                               | reading                                                                         |
| ------------------------------------ | ------------------------------------------------------------------------------- |
| `caughtUp: false`, `cursorSlot` up   | catching up normally — wait                                                     |
| `caughtUp: false`, `cursorSlot` same | stuck: the run banks no cursor, so it is repeating a segment                    |
| `scan: null` after several crons     | no run has ever completed a segment                                             |
| `caughtUp: true`, still `incomplete` | reaching the tip but losing records — a listing or metadata fetch keeps failing |

A stuck walk is upstream, not local: `lastRefresh.error` names the failure when
the run died outright, and when runs report `ok` while standing still the cause
is a listing page or metadata batch that keeps coming back short. Read the run
lines in the deployment's logs to see which. Each run logs one `segment
scanned:` line with its record counts. `(catching up)` alone is a healthy walk
with more history to cover; `(incomplete)` is the marker that matters — it
means a listed transaction never yielded its record, so the run banks no cursor
and the next one re-walks the same segment. That is the state that never
finishes on its own.

### Between an epoch's end and its artifacts

A survey that closed at the last epoch boundary has no artifact for hours, and
that is the healthy state: finalization waits until the end of the survey's
`end_epoch` is `k` blocks deep (2160 on mainnet and preprod, 432 on preview) and
can no longer roll back. That takes about 12 hours on mainnet and preprod and
3.5 on preview, and at most 36 and 7.2. Meanwhile:

- `GET /api/surveys` carries `settling`, `{ epoch, blocksLeft }`, and
  `blocksLeft` falls from one refresh to the next;
- each run logs `finalize: N survey(s) postponed — end epoch not final yet`;
- the survey has no `finalState`, and the app shows its live results under a
  notice.

`finality read failed (will retry)` in the run lines means Koios did not
answer the depth read; the run treats the epoch as not final and the payload
omits `settling` for that snapshot. It matters only if it persists past the
upper bound above, after which the refresh stops asking and finalizes anyway.

## Redeploy a running deployment

A redeploy is the same two steps in one of two orders, and the release's
migrations decide which. Additive ones go first: the new code needs what they
create and the running one never sees them. A migration that drops or narrows
anything the running code still reads goes after the deploy that stops reading
it — applied first, it breaks every serving read for as long as the deploy
takes. The deploy workflow always migrates first, so a narrowing migration
ships in a release of its own, after the one that stops reading what it
removes.

A release carrying both has no safe order, so pick the cheaper casualty.
Deploying first costs `/api/health` and the cron refresh until the migrations
land, while `/health` is answered without touching the database and the serving
reads work off the rows already materialized — usually the side to give up.

Then repeat the checks above. Expect a catch-up rather than a steady state
whenever the release rewound the walker — a generation bump, or a migration that
left no banked scan state: until `scan.caughtUp`, every run reports
`incomplete: true` and nothing finalizes.

The app is a second deployable reading these payloads, and it is always allowed
to be older than the backend — a browser holding it does not reload because a
deploy happened. A release that renames or drops a field the app reads therefore
needs the app deployed in the same window; tabs already open pick it up at
their next load.

Which app build is live answers the same question `/api/health`'s `commit` does,
from the HTML rather than from JSON:

```sh
curl -s https://<app-url>/ | grep tessera-build
```

Both stamps are `git rev-parse HEAD`, so app-versus-backend skew is a string
comparison. A tab already open still holds whatever it loaded — its own
`<head>` names it, and the Settings screen shows it beside the data source.

## Koios quota separation

`KOIOS_TOKEN` is used by operator-critical snapshot scans, proof validation,
finalization, and the cached `/api/tip` and `/api/pparams` routes. Their
calls are reported as `koiosCalls` in `/api/health`.

`KOIOS_PASSTHROUGH_TOKEN` is used only by the uncached, frontend-driven
`/api/tx_status` confirmation route. It never falls back to `KOIOS_TOKEN`; when
unset, those calls use Koios's unauthenticated per-IP quota. They are reported
separately as `passthroughCalls`. Governance-anchor HTTP fetches count as
upstream requests but are not Koios calls. A browser using Tessera's direct
Koios mode supplies its own token and consumes neither backend identity.

`KOIOS_DAILY_LIMIT` states the tier's daily quota, which Koios does not expose
through the API. It is a plain variable rather than a secret, and nothing in
the backend enforces it: it is the denominator `/api/health` reports under
`quotas` and the health footer divides `koiosCalls` by, so a wrong value
misleads a reader instead of throttling a request. Koios enforces the real
quota with 429s, which surface as a failed refresh. What the backend does
enforce on itself is fixed per-pass work ceilings — transactions enriched by
validation, credentials weighted by finalization, ciphertexts decrypted by
reveal — each resumable from what the pass persisted, so a burst postpones
work instead of running a refresh into its time limit, which `/api/health`
reports as `quotas.refreshSecondsPerRun` beside the slowest run of the day. The
Koios quota belongs to the identity, not the deployment, so deployments sharing
one token share one budget while each footer shows only its own share.
Budget before assuming a tier fits: the three-minute cron alone spends roughly
2,000 Koios calls a day per network before any user traffic — four per run (tip,
segment page, drift-rescan page, proposal scan) plus whatever new records cost.
That floor is flat: it is set by the settlement window, not by how much history
the deployment has accumulated.

## Roll back

Vercel rolls a project back by promoting an earlier deployment (`vercel
rollback`, or Instant Rollback in the dashboard). That does not reverse
migrations, and not every migration can be rolled back around: one that
dropped or narrowed something the older code reads makes every version below it
unservable. Check what the release migrated before
choosing a target version. Where such a migration has landed, the ways back are
forward to a fixed version, or a point-in-time restore of the database — which
rewinds the migration ledger along with every write since that point. Turso
restores into a new database (`turso db create <new> --from-db <db> --timestamp
<time>`); point the project's `TURSO_DATABASE_URL` and the GitHub variable at
it, mint a token for it, and redeploy.

After either rollback, repeat both health checks and wait for one successful
refresh before restoring client traffic.

A restore rewinds the materialized rows to their state at that point, and the
refresh no longer rebuilds them from scratch: the next run re-derives only the
settlement window, so anything older stays as the restore left it until the
drift-healing rescan rotates past it (hours, at one page per run). To force the
whole corpus to be re-derived immediately instead — after a restore, or after a
deploy that changed how records project into rows — bump `SCAN_GENERATION` in
`src/refresh.ts` and deploy. The banked generation then mismatches, the cursor
rewinds to the `SINCE` floor, and the walker re-derives forward over as many
crons as the history needs, exactly as on a fresh database. The bump acts on a
banked generation and needs one to act on: a database whose `scan_state` row is
absent re-derives from the floor on its next run whatever the constant says.

## Hide reported content

Reports arrive by email with the page URL. Once legal decides, record the
decision with the **Hide content** workflow (Actions → Run workflow, from
`main`):

- `network`: the website's network;
- `action`: `hide` or `unhide`;
- `target`: the reported URL as is; a `#response=…` URL names a response. A
  governance action's title is `govAction:<gov_action1…>`;
- `case`: the legal case id. It is public, so no names, emails or excerpts.

A `moderation` reviewer other than the starter approves the run. It refuses a
target this network never indexed (usually the wrong `network`) and a no-op,
and takes effect at the next refresh. Check the page, then reply to the
reporter.

The run log never shows the target. `pnpm --filter cardano-tessera-backend hide list`
prints the decisions without keys. Locally, the script reads the Turso
credentials from the environment only, never `.env`; without them it writes the
SQLite file of `NETWORK`.

A point-in-time restore (see Roll back) rewinds the decision log too: re-apply
the later decisions from the workflow's run history.

### Set up the moderation environment

Once, by a repository admin:

1. Create an organization team of approvers (for example
   `tessera-moderation`), legal included.
2. Settings → Environments → New environment `moderation`:
   - Required reviewers: that team, with "Prevent self-review" on.
   - Deployment branches: protected branches only.
   - Secrets `TURSO_AUTH_TOKEN_<NET>` and variables `TURSO_DATABASE_URL_<NET>`
     for each network, as in `testnets` and `production`. A token minted for
     it (`turso db tokens create <db>`) can be revoked alone.
3. Starting a run needs write access; give it to legal only if they should
   start runs.

## Automated moderation

Off until a network's backend project has `TYPESAFE_API_KEY`. Without it the
`/cron/moderate` function returns at once and sends nothing anywhere. With it,
every five minutes, the function sends the surveys and responses not yet
classified to TypeSafe's Jev, up to a hundred per run, and hides each one whose
top score reaches the threshold pinned in `cardano-tessera-moderation`, or
`JEV_HIDE_THRESHOLD` when set (a trial's override; the status prints the one in
force). The hide takes effect at the next refresh, like a manual one.

To turn it on, set `TYPESAFE_API_KEY` as a Production variable of
`tessera-backend-<net>` and redeploy (Redeploy a running deployment): Vercel
gives a variable only to deployments made after it was set. The Cron Jobs
settings must list `/cron/moderate` beside `/cron/refresh`, and the route must
refuse a caller without the secret:

```sh
curl -s -o /dev/null -w "%{http_code}\n" "$BACKEND_URL/cron/moderate"   # 401
```

The first runs work through the backlog: the whole archive, a hundred items
per run. Check its progress, with the network's Turso credentials in the
environment as for `hide list`:

```sh
pnpm --filter cardano-tessera-backend moderation status
```

It prints counts only, as the last run recorded them: how it ended, the items
still unclassified, the failed ones waiting on a retry, and the
last 24 hours' runs, hides and cost. The app's unlinked `/moderation` page
shows the same without the cost, and needs no credentials: off, no run yet,
failing (the last run ended on a classifier error), no run for 15 minutes, or
running. The backlog should fall to zero within a few runs and stay near it.
Items not yet classified stay shown. A count that never falls, or a last run
hours old, is a run failing: the function's logs name each failure, with the
item's key. The classifier uses on-chain text while a survey's presentation document
is unavailable. Fetch and classifier failures retry independently with a delay
capped at about a day. When the document returns, changed text gets a new
verdict that can hide or restore the item at the next refresh.

An automated hide is in `hide list` as `classifier`, its case id the verdict's
id. A report that it hid something legitimate goes through the **Hide content**
workflow like any other, with `unhide` and the legal case id. That decision
stands: the classifier never adds a decision to a key an operator decided on.

To turn it off, remove the variable and redeploy. Its hides stay until
unhidden one by one.

A testnet's key is one of the credentials a `/deploy` of a PR exposes:
rotate it with the others if a PR may have leaked them. Mainnet gets its own
key, which no PR reaches.
