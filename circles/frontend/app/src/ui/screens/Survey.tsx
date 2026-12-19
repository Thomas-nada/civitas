import {
  For,
  Show,
  createEffect,
  createMemo,
  createResource,
  createSignal,
  on,
  onCleanup,
  type Component,
  type JSX,
  type ResourceFetcherInfo,
} from "solid-js";
import { A, useParams } from "@solidjs/router";
import type { SurveyDefinition } from "cip-179";

import {
  auditResponses,
  findSurvey,
  type ChainTip,
  type ProofVerdicts,
  type ResponseAudit,
  type ResponseRecord,
  type SurveyAggregate,
} from "cip-179/domain";
import type { TallyArtifact } from "cip-179/tally";
import { SurveyUnavailableError } from "cardano-tessera-client";

import { focusSurvey } from "~/brand";
import { hasTracks } from "~/domain/circle";
import { Guide } from "~/ui/circles/Guide";
import { Method } from "~/ui/circles/Method";
import { SurveyTabs, useSurveyTab } from "~/ui/circles/Tabs";
import { useApp } from "~/state";
import { computeAlignment } from "~/domain/anchorLink";
import { finalityNotice, type FinalityNotice } from "~/domain/finalityNotice";
import { roleBreakdown } from "~/domain/results";
import { walletCanProveOwner, walletOwns } from "~/domain/roles";
import { usePresentation } from "~/enrichment/usePresentation";
import {
  endsText,
  networkMismatch,
  roleColors,
  roleLabel,
  shortRef,
  viewStatus,
} from "~/ui/format";
import { Results } from "~/ui/results";
import { Disclosure } from "~/ui/components/Disclosure";
import { Empty, type EmptyText } from "~/ui/components/Empty";
import { Note } from "~/ui/components/Note";
import { RoleChips } from "~/ui/components/glyphs";
import { SurveyRef } from "~/ui/components/SurveyRef";
import { TxNotice } from "~/ui/components/TxNotice";
import { PublishLocked, QueuedNote } from "~/ui/components/CartDrawer";
import type { Action } from "~/wallet/action";
import { t, n } from "~/i18n";
import { usePageTitle } from "~/ui/pageTitle";
import kit from "~/ui/kit.module.css";
import css from "./Survey.module.css";

/** How often an open survey page re-reads its responses. */
const REFRESH_MS = 30_000;
const QUIET = "quiet";
type Bundle = Awaited<
  ReturnType<ReturnType<typeof useApp>["source"]["surveyBundle"]>
>;

export const Survey: Component = () => {
  const app = useApp();
  const params = useParams<{ key: string }>();
  const key = () => decodeURIComponent(params.key);
  const found = app.surveySnapshot(key);
  const indexed = createMemo(() => {
    const snap = found.snap();
    return snap ? findSurvey(snap.surveys, key()) : undefined;
  });
  // A just-created survey isn't indexed yet — fall back to its optimistic twin.
  const survey = createMemo(
    () => indexed() ?? app.optimisticSurveys().find((a) => a.key === key()),
  );

  // The survey's own slice — raw responses (audit/tally/reveal need them),
  // cancellations, tip — fetched lazily; the list payload deliberately carries
  // none of it. Keyed on the *indexed* record: an optimistic survey isn't
  // fetchable yet (nothing on-chain), and auditing it as "no responses" is
  // exactly right.
  const [bundle, { refetch: refetchBundle }] = createResource(
    () => indexed()?.record.ref,
    // A quiet refresh keeps what is on screen when it fails.
    (ref, { value, refetching }: ResourceFetcherInfo<Bundle>) => {
      const fresh: Promise<Bundle> = app.source.surveyBundle(ref);
      return refetching === QUIET && value ? fresh.catch(() => value) : fresh;
    },
  );
  // Only the first load counts as loading: a refresh swaps the responses in
  // place instead of blanking the results.
  const bundleLoading = (): boolean =>
    bundle.loading && bundle.latest === undefined;
  const refreshBundle = (): void => {
    if (document.visibilityState !== "visible" || bundle.loading) return;
    void Promise.resolve(refetchBundle(QUIET)).catch(() => {});
  };
  const refresher = setInterval(refreshBundle, REFRESH_MS);
  document.addEventListener("visibilitychange", refreshBundle);
  onCleanup(() => {
    clearInterval(refresher);
    document.removeEventListener("visibilitychange", refreshBundle);
  });
  // The visitor's own transaction confirming is the likeliest new response.
  const confirmed = createMemo(
    () => app.pendingTxs().filter((p) => p.status === "confirmed").length,
  );
  createEffect(on(confirmed, refreshBundle, { defer: true }));
  // Same swallow-the-promise rule as `reload`: a failed retry is already
  // captured in `bundle.error`.
  const retryBundle = (): void => {
    void Promise.resolve(refetchBundle()).catch(() => {});
  };
  // The bundle's 451 covers a list loaded before the hide.
  const withheld = (): boolean =>
    found.withheld() || bundle.error instanceof SurveyUnavailableError;

  // The final tally artifact, read by the hash the survey's final state names:
  // the by-hash address is the one a browser may cache for good, while a
  // survey's artifact is re-emitted under a new hash when a ruleset changes
  // its shape. Only the serving tier decides final states. Any fetch error
  // degrades to the raw view, never blocks the page.
  const [artifactRes] = createResource(
    () => {
      const final = found.snap()?.finalState?.[key()];
      return final && "artifactHash" in final ? final.artifactHash : undefined;
    },
    async (hash) => (await app.source.artifactByHash?.(hash)) ?? null,
  );
  // A fetch error is captured in `artifactRes.error` (like `bundle`/`list`) and
  // guarded here, degrading to the raw view rather than blocking the page.
  const artifact = (): TallyArtifact | null =>
    (artifactRes.error ? null : artifactRes()) ?? null;

  // External-content surveys: fetch + hash-verify the off-chain presentation
  // doc and render its labels; `pres.def()` falls back to the on-chain
  // definition (count forms, blank titles) until/unless it resolves.
  const pres = usePresentation(() => survey()?.record.definition);
  const def = (): SurveyDefinition | undefined => pres.def();

  // On a site about one survey the wallet's role is the one it answers as, so
  // the header never shows a role this survey turns away.
  createEffect(() => {
    const eligible: readonly number[] | undefined =
      survey()?.record.definition.eligibleRoles;
    if (!focusSurvey() || !eligible || eligible.length === 0) return;
    const active = app.activeRole();
    if (active !== null && eligible.includes(active)) return;
    const role = app.claimableRoles().find((r) => eligible.includes(r));
    if (role !== undefined) app.setActiveRole(role);
  });
  usePageTitle(() => def() && (def()!.title || t("survey.untitledSurvey")));

  // Audit the raw responses for this survey: `counted` is the valid, deduped
  // set to tally; `excluded` is the breakdown. On the serving tier the bundle
  // carries the backend's decided credential-proof verdicts, so proof failures
  // are excluded too (pre-dedup — an unproven later ballot must not supersede
  // a proven earlier one); a response with no verdict yet stays counted. In
  // direct-Koios mode there are no verdicts and the audit is purely on-chain.
  const verdicts = (): ProofVerdicts | undefined =>
    (bundle.error ? undefined : bundle())?.verdicts;
  const audit = createMemo<ResponseAudit>(() => {
    const s = survey();
    const b = bundle.error ? undefined : bundle();
    if (!s || !b) return { counted: [], excludedRecords: [] };
    return auditResponses(b.responses, s.record, b.verdicts);
  });
  const records = createMemo<ResponseRecord[]>(() => audit().counted);

  // Per-role response counts (plain integers, no cross-role percentages —
  // separate electorates aren't comparable as shares of one whole). Works even
  // while sealed: role + credential are plaintext; only the answers are sealed.
  const roleCounts = createMemo(() =>
    roleBreakdown(records().map((r) => r.response)),
  );

  // The chain tip drives the summary's "ends" countdown; guarded like the list
  // read so an errored snapshot degrades to "—" rather than throwing.
  const tip = createMemo<ChainTip | undefined>(() => found.snap()?.tip);

  const tab = useSurveyTab();
  const finality = createMemo<FinalityNotice | null>(() => {
    const snap = found.snap();
    const s = indexed();
    if (!snap || !s) return null;
    return finalityNotice({
      network: app.config.network,
      tip: snap.tip,
      status: s.status,
      talliable: s.talliable,
      endEpoch: s.record.definition.endEpoch,
      settling: snap.settling,
      finalizes: snap.finalState !== undefined,
      decided: snap.finalState?.[key()] !== undefined,
    });
  });

  // A coarse clock that ticks while the page is open, so a sealed survey's
  // reveal affordance lights up the moment its drand round publishes — without
  // a reload. 30s granularity is plenty against drand's 3s period.
  const [now, setNow] = createSignal(Math.floor(Date.now() / 1000));
  const clock = setInterval(
    () => setNow(Math.floor(Date.now() / 1000)),
    30_000,
  );
  onCleanup(() => clearInterval(clock));

  return (
    <main class={css.page}>
      <Show when={!focusSurvey()}>
        <A href="/" class={kit.back}>
          {t("survey.backAll")}
        </A>
      </Show>

      <Show
        when={!withheld() && survey()}
        fallback={
          <Empty
            loading={found.loading()}
            error={found.error()}
            onRetry={() => app.reload()}
            text={emptyText(withheld())}
          />
        }
      >
        {(sv) => (
          <>
            <Header
              s={sv()}
              def={def() ?? sv().record.definition}
              keyStr={key()}
              roleCounts={roleCounts()}
              total={records().length}
              tip={tip()}
              secondsPerEpoch={app.config.secondsPerEpoch}
              nowUnix={now()}
            />

            <Show when={!indexed() && app.optimisticStuck().has(key())}>
              <NotOnChainNotice />
            </Show>

            <Show when={sv().cancellationClaimed}>
              <ClaimedCancellationNotice />
            </Show>

            <Show when={!sv().talliable}>
              <InvalidDefinitionNotice />
            </Show>

            <Show when={pres.external() && pres.unavailable()}>
              <LabelsUnavailable keyStr={key()} />
            </Show>

            <Show
              when={
                viewStatus(sv()) === "public" || viewStatus(sv()) === "sealed"
              }
            >
              <div class={css.respondCtaRow}>
                <A
                  href={`/survey/${encodeURIComponent(key())}/respond`}
                  class={`${kit.button} ${kit.primary}`}
                >
                  {t("survey.respondCta")}
                </A>
                {/* Dev-only: answer the same survey through the embeddable
                    <tessera-respond> widget instead, via the reference-host
                    page. Never present in production (see App.tsx). */}
                {import.meta.env.DEV && (
                  <A
                    href={`/dev/widget/${encodeURIComponent(key())}`}
                    class={`${kit.button} ${css.respondDevCta}`}
                  >
                    <span class={css.respondDevTag}>DEV</span> Respond via
                    widget
                  </A>
                )}
              </div>
            </Show>

            <Show when={tab()}>
              <SurveyTabs />
            </Show>
            <Show when={tab() === "guide"}>
              <Guide />
            </Show>
            <Show when={tab() === "method"}>
              <Method />
            </Show>

            {/* Cancelling proves the owner credential with a signature, so a
                script owner this wallet controls can be matched but never
                cancelled from here. */}
            <Show
              when={
                sv().status === "active" &&
                app.wallet() &&
                walletCanProveOwner(
                  app.wallet()!.identity,
                  sv().record.definition.owner,
                )
              }
            >
              <OwnerControls s={sv()} />
            </Show>
            {/* Once an advertising action is discovered the badge card above
                announces it and this card would read as an undone to-do, so it
                goes away. */}
            <Show
              when={
                !focusSurvey() &&
                sv().status === "active" &&
                sv().govLinks.length === 0
              }
            >
              <LinkSurveyCta
                keyStr={key()}
                endEpoch={sv().record.definition.endEpoch}
                owner={
                  !!app.wallet() &&
                  walletOwns(
                    app.wallet()!.identity,
                    sv().record.definition.owner,
                  )
                }
              />
            </Show>

            <Show when={finality()}>
              {(notice) => <FinalityNoticeCard notice={notice()} />}
            </Show>

            {/* Results render from the survey's own bundle; until it lands (or
                if it fails) show the same loading/error affordance as the page
                shell, never a tally that silently reads as "0 responses". */}
            <Show when={tab() !== "guide" && tab() !== "method"}>
              <Show
                when={!bundleLoading() && !bundle.error}
                fallback={
                  <Empty
                    loading={bundleLoading()}
                    error={bundle.error}
                    onRetry={retryBundle}
                    text={emptyText(false)}
                  />
                }
              >
                <Show when={bundle()?.redactions?.length}>
                  {(count) => <HiddenResponsesNote count={count()} />}
                </Show>
                <Results
                  s={sv()}
                  def={def() ?? sv().record.definition}
                  keyStr={key()}
                  artifact={artifact()}
                  audit={audit()}
                  responses={bundle()?.responses ?? []}
                  verdicts={verdicts()}
                  nowUnix={now()}
                />
              </Show>
            </Show>
          </>
        )}
      </Show>
    </main>
  );
};

/**
 * Shown when an in-window cancellation referencing this survey exists but
 * couldn't be verified as the owner's (forgery, unsupported owner type, or —
 * for a closed survey in direct-Koios mode — a proof the scan never fetches).
 * An unverified claim never closes a survey, so this is informational: it keeps
 * the attempted suppression visible (finding 6) without acting on it, whether
 * the survey is still open or already ended.
 */
const ClaimedCancellationNotice: Component = () => (
  <Note kind="warn" style={{ "margin-top": "14px" }}>
    <strong>{t("survey.claimedNoticeStrong")}</strong>{" "}
    {t("survey.claimedNoticeRest")}
  </Note>
);

/**
 * Shown on an optimistic survey whose defining tx has stayed unconfirmed past
 * the slow threshold: mempool eviction means it may never land (finding 61).
 * The entry is kept — the author needs the receipt to republish — but readers
 * see the doubt instead of a survey presented as fact.
 */
const NotOnChainNotice: Component = () => (
  <Note kind="warn" style={{ "margin-top": "14px" }}>
    <strong>{t("survey.notOnChainNoticeStrong")}</strong>{" "}
    {t("survey.notOnChainNoticeRest")}
  </Note>
);

/**
 * Shown on a closed survey the serving tier has not decided yet: the results
 * below are the live ones, and the final result waits until the end of the
 * survey's end epoch can no longer roll back.
 */
const FinalityNoticeCard: Component<{ notice: FinalityNotice }> = (props) => {
  const rest = (): string => {
    const notice = props.notice;
    if (notice.kind === "finalizing") return t("survey.finalizingNoticeRest");
    return notice.hoursLeft === 0
      ? t("survey.settlingNoticeRestSoon")
      : t("survey.settlingNoticeRest", { hours: n(notice.hoursLeft) });
  };
  return (
    <Note kind="warn" style={{ "margin-top": "14px" }}>
      <strong>
        {props.notice.kind === "settling"
          ? t("survey.settlingNoticeStrong")
          : t("survey.finalizingNoticeStrong")}
      </strong>{" "}
      {rest()}
    </Note>
  );
};

/**
 * Hidden responses are left out of everything below; the final result, computed
 * from the chain, still counts them.
 */
const HiddenResponsesNote: Component<{ count: number }> = (props) => (
  <Note kind="warn" style={{ "margin-top": "14px" }}>
    {props.count === 1
      ? t("survey.hiddenResponsesOne")
      : t("survey.hiddenResponsesMany", { n: n(props.count) })}
  </Note>
);

/**
 * Shown when the on-chain definition is spec-invalid (non-v5 or structurally
 * invalid): the survey is untalliable (findings 10/11) — no reproducible tally
 * is produced and responding is blocked, since a conformant reader never counts
 * it.
 */
const InvalidDefinitionNotice: Component = () => (
  <Note kind="warn" style={{ "margin-top": "14px" }}>
    <strong>{t("survey.invalidNoticeStrong")}</strong>{" "}
    {t("survey.invalidNoticeRest")}
  </Note>
);

// ----------------------------------------------------------------------------
// Owner controls (cancel)
// ----------------------------------------------------------------------------

/**
 * Shown only to the connected wallet that owns an *active* survey and can prove
 * it. Cancelling publishes a tag-2 cancellation referencing this survey,
 * proving the owner credential via required_signers (CIP-179 mechanism A). The
 * definition stays on-chain; new responses are rejected from then on.
 */
const OwnerControls: Component<{ s: SurveyAggregate }> = (props) => {
  const app = useApp();
  const [confirming, setConfirming] = createSignal(false);
  const [cancelling, setCancelling] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  const [hash, setHash] = createSignal<string | null>(null);
  const [queued, setQueued] = createSignal(false);
  // With something already waiting, cancelling would publish that too — so the
  // button queues instead, and the cart is where it all goes out.
  const queueing = (): boolean => app.cart().length > 0;
  // Block cancelling while the wallet is on a different network than the app, so
  // the cancellation isn't broadcast to the wrong chain (a paid no-op that leaves
  // the real survey open). Mirrors the create/respond/propose submit gates.
  const mismatch = (): boolean =>
    networkMismatch(app.wallet()?.identity.networkId, app.config.network);

  const cancellation = (): Action => {
    const def = props.s.record.definition;
    return {
      kind: "cancel",
      cancellation: props.s.record.ref,
      proveCredentials: [def.owner],
      title: def.title || undefined,
    };
  };

  const onCancel = async (queueOnly: boolean) => {
    if (queueOnly) {
      app.enqueue([cancellation()]);
      setQueued(true);
      return;
    }
    setCancelling(true);
    setError(null);
    try {
      const hashes = await app.submitOrQueue([cancellation()]);
      if (hashes) setHash(hashes[0] ?? null);
      else setQueued(true);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setCancelling(false);
    }
  };

  return (
    <Show
      when={hash() === null && !queued()}
      fallback={
        <Show when={hash()} fallback={<QueuedNote />}>
          {(h) => (
            <TxNotice
              title={t("survey.cancelSubmittedTitle")}
              hash={h()}
              body={t("survey.cancelSubmittedBody")}
            />
          )}
        </Show>
      }
    >
      <div class={css.ownerBar}>
        <span class={css.ownerText}>
          <b class={css.ownerTextStrong}>{t("survey.ownerTextStrong")}</b>{" "}
          {t("survey.ownerText")}
        </span>
        <Show when={!app.cartLocked()} fallback={<PublishLocked />}>
          <Show
            when={confirming()}
            fallback={
              <button
                onClick={() => setConfirming(true)}
                disabled={mismatch()}
                class={`${kit.button} ${kit.danger}`}
              >
                {t("survey.cancelSurvey")}
              </button>
            }
          >
            <div class={css.confirmRow}>
              <button
                onClick={() => void onCancel(queueing())}
                disabled={cancelling() || (mismatch() && !queueing())}
                class={`${kit.button} ${queueing() ? kit.primary : kit.cta}`}
              >
                {cancelling()
                  ? t("survey.cancelling")
                  : queueing()
                    ? t("cart.addToCart")
                    : t("survey.confirmCancel")}
              </button>
              <Show when={!queueing()}>
                <button
                  onClick={() => void onCancel(true)}
                  disabled={cancelling()}
                  class={kit.button}
                >
                  {t("cart.addToCart")}
                </button>
              </Show>
              <button
                onClick={() => setConfirming(false)}
                disabled={cancelling()}
                class={kit.button}
              >
                {t("survey.keep")}
              </button>
            </div>
          </Show>
        </Show>
        <Show when={mismatch()}>
          <div class={css.ownerError}>
            {t("survey.switchNetwork", { network: app.config.network })}
          </div>
        </Show>
        <Show when={error()}>
          <div class={css.ownerError}>{error()}</div>
        </Show>
      </div>
    </Show>
  );
};

// ----------------------------------------------------------------------------
// Link this survey to a governance action
// ----------------------------------------------------------------------------

/**
 * Entry to the link tool (`/survey/:key/link`), shown while the survey has no
 * discovered advertising action: open for its owner, folded for anyone else.
 * CIP-179 lets anyone propose a linking action, and a link never implies common
 * authorship; folding it for others is a Tessera product choice about whom the
 * tool helps first. CIP-179 v5 allows several
 * links and the tool itself still accepts an already-linked survey, but the
 * card disappears once one exists — the linked-action badge already tells the
 * story. It also closes once the submission window has passed: an action
 * proposed after `end_epoch − gov_action_lifetime` outlives the survey and
 * can never link it.
 */
const LinkSurveyCta: Component<{
  keyStr: string;
  endEpoch: number;
  owner: boolean;
}> = (props) => {
  const app = useApp();
  const tip = () => (app.list.error ? undefined : app.list())?.tip;
  const alignment = createMemo(() =>
    computeAlignment({
      hasLink: true,
      tip: tip(),
      surveyEndEpoch: props.endEpoch,
      secondsPerEpoch: app.config.secondsPerEpoch,
    }),
  );
  const passedWindow = () => {
    const w = alignment()?.window;
    const now = tip();
    return w && now && now.epoch > w.submitEpoch ? w : undefined;
  };
  return (
    <Disclosure
      class={css.linkPanel}
      summary={t("survey.linkTitle")}
      open={props.owner}
    >
      <Show
        when={!passedWindow()}
        fallback={
          <p class={css.linkBody}>
            {t("survey.linkWindowClosed", {
              submitEpoch: passedWindow()!.submitEpoch,
            })}
          </p>
        }
      >
        <p class={css.linkBody}>{t("survey.linkHint")}</p>
        <A
          href={`/survey/${encodeURIComponent(props.keyStr)}/link`}
          class={kit.link}
        >
          {t("survey.linkCta")}
        </A>
      </Show>
    </Disclosure>
  );
};

// ----------------------------------------------------------------------------
// Header
// ----------------------------------------------------------------------------

const Header: Component<{
  s: SurveyAggregate;
  def: SurveyDefinition;
  keyStr: string;
  roleCounts: ReadonlyArray<{ role: number; count: number }>;
  total: number;
  tip: ChainTip | undefined;
  secondsPerEpoch: number;
  nowUnix: number;
}> = (props) => {
  const ends = (): string =>
    props.tip
      ? endsText(props.s, props.tip, props.secondsPerEpoch, props.nowUnix)
      : "—";
  return (
    <div class={css.header}>
      <div class={css.headerTop}>
        <SurveyRef keyStr={props.keyStr} />
      </div>
      <h1 class={`${kit.surveyTitle} ${css.headerTitle}`}>
        {props.def.title || t("survey.untitledSurvey")}
      </h1>
      <Show when={props.def.description}>
        <p class={css.headerDesc}>{props.def.description}</p>
      </Show>

      <For each={props.s.govLinks}>
        {(link) => (
          <div class={css.govLinkCard}>
            <span class={`${kit.chip} ${kit.chipGov} ${css.govLinkBadge}`}>
              {t("survey.govLinkBadge")}
            </span>
            <div class={css.govLinkMain}>
              <div class={css.govLinkText}>
                <Show
                  when={link.title}
                  fallback={<>{t("survey.govLinkAdvertisedFallback")}</>}
                >
                  {t("survey.govLinkAdvertisedBy")}{" "}
                  <b class={css.govLinkTextStrong}>{link.title}</b>
                </Show>{" "}
                <span class={css.govLinkActionId}>{link.actionId}</span>
              </div>
              <div class={css.govLinkMeta}>
                {t("survey.govLinkMeta", { epoch: link.endEpoch })}
              </div>
            </div>
          </div>
        )}
      </For>

      <div class={css.summary}>
        <div class={css.summaryMeta}>
          {/* Two ways to answer are not two questions. */}
          <Show when={!hasTracks(props.def)}>
            <SummaryItem label={t("survey.summaryQuestions")}>
              <span class={css.summaryValue}>
                {n(props.def.questions.length)}
              </span>
            </SummaryItem>
          </Show>
          <Show when={props.def.eligibleRoles.length > 0}>
            <SummaryItem label={t("survey.summaryEligible")}>
              <RoleChips roles={props.def.eligibleRoles} />
            </SummaryItem>
          </Show>
          <SummaryItem label={t("survey.summaryEnds")}>
            <span class={css.summaryValue}>{ends()}</span>
          </SummaryItem>
          <SummaryItem label={t("survey.summaryResponses")}>
            <span class={css.summaryValue}>{n(props.total)}</span>
          </SummaryItem>
        </div>

        {/* Plain per-role response counts — no percentages, no comparative
            bars: separate electorates aren't slices of one whole. */}
        <Show when={props.roleCounts.length > 0}>
          <div class={css.summaryRoles}>
            <For each={props.roleCounts}>
              {(rc) => {
                const [color, bg] = roleColors(rc.role);
                return (
                  <span class={css.summaryRole}>
                    <span
                      class={css.summaryRoleChip}
                      style={{ "--role-color": color, "--role-bg": bg }}
                    >
                      {roleLabel(rc.role)}
                    </span>
                    <span class={css.summaryRoleCount}>{n(rc.count)}</span>
                  </span>
                );
              }}
            </For>
          </div>
        </Show>
      </div>
    </div>
  );
};

/** One labelled metadata pair in the survey summary card. */
const SummaryItem: Component<{ label: string; children: JSX.Element }> = (
  props,
) => (
  <div class={css.summaryItem}>
    <span class={kit.label}>{props.label}</span>
    {props.children}
  </div>
);

// ----------------------------------------------------------------------------
// Final weighted results (artifact view)
// ----------------------------------------------------------------------------

/**
 * External-content survey whose off-chain presentation document couldn't be
 * fetched or failed its hash check. Labels are missing, but the survey is fully
 * answerable and tallyable from on-chain data (indices + constraints).
 */
const LabelsUnavailable: Component<{ keyStr: string }> = (props) => (
  <div class={css.labelsUnavailable}>
    <span class={css.labelsIcon}>⚠</span>
    <div class={css.labelsMain}>
      <div class={css.labelsTitle}>{t("survey.labelsTitle")}</div>
      <p class={css.labelsBody}>
        {t("survey.labelsBody1")}
        <span class={css.labelsCode}>{shortRef(props.keyStr)}</span>
        {t("survey.labelsBody2")} <b>{t("survey.labelsBodyAccurate")}</b>{" "}
        {t("survey.labelsBody3")} <i>{t("survey.labelsBodyIndices")}</i>
        {t("survey.labelsBody4")}
      </p>
    </div>
  </div>
);

/** Read through a getter at each call site, so it re-reads on a locale switch. */
const emptyText = (withheld: boolean): EmptyText => ({
  loading: t("survey.loading"),
  notFound: withheld ? t("survey.withheld") : t("survey.notFound"),
  error: t("survey.loadError"),
  retry: t("survey.retry"),
});
