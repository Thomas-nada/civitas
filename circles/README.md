# Surveys and Polls

> **This is a rebranded copy of [Tessera](https://github.com/cardano-foundation/Tessera)**
> by the Cardano Foundation, licensed under Apache-2.0 (see `LICENSE`).
> Changes from upstream are limited to branding: the product name and header
> (`frontend/app/src/brand.ts`), interface text, the tab title and icon, and
> the terms page, whose operator details are placeholders. A network can
> also be focused on one survey there, which hides the survey list and survey
> creation; and a survey of amounts per category is drawn as circles. Package names,
> storage keys, the `<tessera-respond>` widget and the backend are unchanged,
> so upstream updates still merge cleanly. The original README follows.

---

# Tessera

A browser app to **create, browse, respond to, and tally** on-chain surveys and
polls on Cardano, implementing [CIP-179][cip179] (transaction metadata **label
17**).

Surveys live entirely in transaction metadata — no smart contracts, no custom
backend required to read them. Responses can be **public** or **sealed**
(timelock-encrypted with [drand][drand] for delayed reveal), eligibility is
scoped by on-chain **role** (DRep, SPO, CC, Stakeholder, Keyholder), and tallies are
computed client-side directly from chain data.

> **Status:** active development, end to end. The app covers the whole survey
> lifecycle, and the Tier-1 serving backend validates responses, snapshots
> stake/voting-power weights at each survey's end epoch, and finalizes closed
> surveys into **content-addressed result artifacts** that anyone can re-derive
> from chain data with `packages/verifier` (`docs/AUDIT.md`). See
> `backend/ARCHITECTURE.md` for the design and `backend/TALLY-SPEC.md` for the
> counting rules.

## Governance linkage

A survey can be advertised by a Conway **governance action** (CIP-179
_Action → Survey_ linkage): the action's anchor metadata carries the survey's
ref, and Tessera surfaces the link on the explore and survey pages once the
action's voting deadline matches the survey's end epoch.

The survey page offers its owner, and anyone in Pro mode, a link tool at
**`/survey/:key/link`** that
produces the linked CIP-108 anchor document — from a minimal built-in form, or
by inserting the link (and its `@context` terms) into a document your
governance tooling produced. It states the one epoch the action must be
proposed in, with dates; hashes the exact emitted bytes and pins them to your
configured IPFS providers (or you host them yourself) so the served document
matches the on-chain hash; and can build, sign, and submit an **Info Action**
carrying the anchor from a CIP-30 wallet. For other action kinds, take the
document, hash, and URL to your own tooling.

## Repository layout

| Path                          | What it is                                                                                                                                                                                                                                                                                                     |
| ----------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `frontend/app`                | The browser app — [SolidJS][solid] + [Vite][vite] + TypeScript.                                                                                                                                                                                                                                                |
| `packages/cip179`             | The reusable `cip-179` package: label-17 codec plus the cross-implementation domain / tally / txproof / tlock surface.                                                                                                                                                                                         |
| `packages/client`             | `cardano-tessera-client`: the typed client over a Tessera backend's HTTP contract — payload types and constants, one method per route decoding into `cip-179` types, the contract version check, and the per-network epoch calendar.                                                                           |
| `packages/core`               | Tessera app core (`cardano-tessera-core`): the `DataSource` seam, in-memory keyset paging, the survey-list aggregation adapter, the read configuration, and parsing and applying a survey's presentation document. The HTTP contract lives in `cardano-tessera-client`, the domain/tally surface in `cip-179`. |
| `packages/koios`              | The Koios read path (`KoiosDataSource`, tally inputs), shared by direct mode, backend, and verifier.                                                                                                                                                                                                           |
| `packages/moderation`         | `cardano-tessera-moderation`: the text a classifier sees for a survey or response, the classifier interface, and the pinned Jev adapter with its policy and hide threshold; shared by the server and the evaluation tooling.                                                                                   |
| `packages/respond-core`       | `cardano-tessera-respond-core`: the pure, framework-free answering core (drafting, responder eligibility, i18n factory, lazy sealed wrapper) shared by the app and the widget.                                                                                                                                 |
| `packages/respond-ui`         | `cardano-tessera-respond-ui`: the shared SolidJS question card, per-question body components and the header and banners around them, so the app and the widget cannot drift in answering behavior.                                                                                                             |
| `packages/respond-widget`     | `cardano-tessera-respond`: the embeddable `<tessera-respond>` custom element — answer a survey anywhere, emitting a ready-to-attach label-17 payload. Framework-agnostic; wallets/chain stay host-side.                                                                                                        |
| `packages/respond-react`      | `cardano-tessera-respond-react`: React 18/19 bindings for the widget — typed props synced as DOM properties, `tessera:*` events as callbacks.                                                                                                                                                                  |
| `packages/verifier`           | Standalone CLI that re-derives a survey's result artifact from chain data and checks its content hash; how to run it is `docs/AUDIT.md`.                                                                                                                                                                       |
| `packages/dolos`              | The verifier's inputs from two Dolos nodes replayed from Mithril-certified immutable files, instead of Koios; the recipe is in `docs/AUDIT.md`.                                                                                                                                                                |
| `packages/mithril`            | Tally inputs read from a Mithril ledger snapshot, for comparison with Koios; an estimate, not an audit (its README).                                                                                                                                                                                           |
| `packages/amaru-store-reader` | The verifier's inputs read from an Amaru node's own stores, a Rust crate outside the pnpm workspace; the recipe is in its README.                                                                                                                                                                              |
| `packages/amaru`              | The verifier's inputs from what `amaru-store-reader` printed, instead of Koios.                                                                                                                                                                                                                                |
| `examples/`                   | Minimal React host app for the widget, built in CI so framework compatibility regressions fail a build.                                                                                                                                                                                                        |
| `backend/server`              | Tier-1 serving backend: cached chain reads, response validation, weight snapshots, artifact finalization. Node or Turso.                                                                                                                                                                                       |
| `backend/moderation-eval`     | Offline tooling that scores classifiers against a labelled set of surveys and responses kept in a separate private repository, to choose and re-check the hide threshold.                                                                                                                                      |
| `backend/deps`                | Indexer submodules (Adder / Yaci Store / Oura) for a future Tier-2; design notes in `backend/*.md`.                                                                                                                                                                                                            |

## Quick start

Requires **Node ≥ 22.5** and **pnpm ≥ 10** ([install pnpm][pnpm]). This is a
pnpm workspace — install once at the repository root:

```sh
pnpm install
pnpm --filter cardano-tessera-backend dev   # terminal 1
pnpm --filter tessera-app dev               # terminal 2
```

The app serves at http://127.0.0.1:3000, reading chain data through the local
backend — **no Koios token needed**, for reads or for building transactions
(they are signed and submitted by your CIP-30 wallet). The dev server points
at `http://localhost:8787` by default; set `TESSERA_BACKEND_URL` to use
another address.

Both halves default to Preview. To run the same pair against **preprod**, pin
the network on each side — the app checks the backend's `/health` and refuses
one serving a different network:

```sh
pnpm --filter cardano-tessera-backend dev:preprod   # terminal 1
pnpm --filter tessera-app dev:preprod               # terminal 2
```

Each backend network caches into its own `tessera-cache-$NETWORK.sqlite`, so
switching costs a re-scan but never mixes two chains' records.

Alternatively, skip the backend and let the browser scan [Koios][koios]
directly (the power-user/offline path): a dev server does this with an empty
`TESSERA_BACKEND_URL= pnpm --filter tessera-app dev`, a deployed build when
its backend URL is configured empty.
That path requires an authenticated Koios token (tier 1 is free): the anonymous
tier does not send CORS headers, so browser requests need one. Paste it in the
app's **Settings**; it is stored in the browser and never built into the bundle.

### Configuration

**One deployment serves one network**, on both halves and with no runtime
switch: the app is built for a network and refuses a backend whose `/health`
reports a different one. Frontend build configuration is public — it ships in
the bundle — but deployment-specific, so it comes from build-time environment
variables (the Vercel projects' variables, or the git-ignored
`frontend/app/.env.deploy` for a local build, from the committed `.example`)
rather than committed code. The variables and their rules are in each half's
README.

IPFS reads race a built-in list of public gateways (no config); IPFS _pinning_
(for authoring external content / rationales) uses per-provider API tokens
entered in Settings, stored only in the browser.

## Development

The repo is a pnpm workspace over the paths above, plus the `examples/` host
app. Packages are consumed from TypeScript source (Vite aliases / `exports`
pointing at `src`), so cross-package edits are live with no build step.

From the repository root:

| Command                                                                              | What it does                                                                 |
| ------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------- |
| `pnpm -r type-check`                                                                 | Type-check every package.                                                    |
| `pnpm -r test`                                                                       | Run every package's unit tests (Vitest).                                     |
| `pnpm --filter cardano-tessera-backend dev`                                          | Run the Tier-1 backend locally (see its [README](backend/server/README.md)). |
| `pnpm --filter cardano-tessera-backend dev:preprod`                                  | Same, pinned to preprod (`dev:preview` / `dev:mainnet` likewise).            |
| `pnpm --filter tessera-app dev`                                                      | Start the app's Vite dev server.                                             |
| `pnpm --filter tessera-app dev:preprod`                                              | Start the app's dev server in preprod mode.                                  |
| `pnpm --filter tessera-app build`                                                    | Production build of the app (the preview target).                            |
| `pnpm --filter cardano-tessera-verifier verify -- --backend <url> --survey <tx>:<i>` | Re-verify a survey's final result artifact from chain data.                  |

Formatting is Prettier over the whole repo: `pnpm format` / `pnpm format:check`
at the root.

Each half has one deployment per network. The app deploys to Vercel from
GitHub Actions on each merge to `main` that affects it (see the app's
[README](frontend/app/README.md)). The backend deploys the same way, as two
Vercel functions over a Turso database (see its
[README](backend/server/README.md)). The `backend/deps` submodules are not
needed for any of this; to fetch them anyway:
`git submodule update --init --recursive`.

## Contributing

Contributions are welcome — see [CONTRIBUTING.md](CONTRIBUTING.md) for the CI
checks a PR must pass and the versioning rules of the surfaces with outside
consumers.

## License

The **code** in this repository is licensed under the [Apache License
2.0](LICENSE).

[cip179]: https://github.com/cardano-foundation/CIPs/tree/master/CIP-0179
[drand]: https://drand.love/
[solid]: https://www.solidjs.com/
[vite]: https://vite.dev/
[pnpm]: https://pnpm.io/installation
[koios]: https://koios.rest/
