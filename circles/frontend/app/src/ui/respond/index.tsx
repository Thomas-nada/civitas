import {
  batch,
  Show,
  createEffect,
  createMemo,
  createResource,
  createSignal,
  type Component,
} from "solid-js";
import { A, useParams } from "@solidjs/router";
import {
  Role,
  type Credential,
  type SealedSubmissionMode,
  type SurveyDefinition,
  type SurveyResponse,
} from "cip-179";

import { SurveyUnavailableError } from "cardano-tessera-client";
import { focusSurvey } from "~/brand";
import { useApp } from "~/state";
import { dedupeResponses, findSurvey, refKey } from "cip-179/domain";
import type { Responder } from "cardano-tessera-respond-core";
import {
  Notice,
  RespondedBanner,
  SealedBanner,
  SurveyHeader,
  createFinish,
  createResponseDraft,
  focusPrompt,
} from "cardano-tessera-respond-ui";
import { walletResponder } from "~/domain/roles";
import { usePresentation } from "~/enrichment/usePresentation";
import { Disclosure } from "~/ui/components/Disclosure";
import { Empty } from "~/ui/components/Empty";
import { Note } from "~/ui/components/Note";
import { SurveyRef } from "~/ui/components/SurveyRef";
import { OnchainPreview } from "~/ui/components/OnchainPreview";
import { ErrorBox, ProblemList } from "~/ui/components/Feedback";
import { PublishLocked, QueuedNote } from "~/ui/components/CartDrawer";
import { SubmitProgressModal } from "~/ui/components/SubmitProgress";
import { networkMismatch, viewStatus } from "~/ui/format";
import type { WalletIdentity } from "~/wallet/types";
import { t } from "~/i18n";
import {
  amountLimits,
  circleOfDrafts,
  circleSpec,
  circleTracks,
  trackOf,
  type Track,
} from "~/domain/circle";
import { AmountLimitsNote } from "~/ui/circles/AmountLimits";
import { MyCircle } from "~/ui/circles/MyCircle";
import { TrackChoice } from "~/ui/circles/TrackChoice";
import { CliDrepEntry, CliPanel } from "./Cli";
import { FormGate } from "./Gate";
import { responseDrafts } from "./draft";
import { LabelsAbsentBanner, RestoredBanner } from "./Header";
import { QuestionList, RespondContexts } from "./Question";
import { RationaleSection, createRationale } from "./Rationale";
import { SubmitBar, SubmittedPanel } from "./Submit";
import { createDeadline } from "./deadline";
import { createOnchainPreview, createSubmission } from "./submission";
import { usePageTitle } from "~/ui/pageTitle";
import kit from "~/ui/kit.module.css";
import css from "./respond.module.css";

export const Respond: Component = () => {
  const app = useApp();
  const params = useParams<{ key: string }>();
  const key = () => decodeURIComponent(params.key);
  const found = app.surveySnapshot(key);

  // Fall back to the optimistic set so a just-created survey is answerable
  // immediately, before Koios indexes it (mirrors the results page).
  const indexed = createMemo(() => {
    const snap = found.snap();
    return snap ? findSurvey(snap.surveys, key()) : undefined;
  });
  const survey = createMemo(
    () => indexed() ?? app.optimisticSurveys().find((a) => a.key === key()),
  );

  // The survey's raw responses ride in its lazily-fetched bundle (the list
  // payload carries only counts); they're needed here solely to pre-fill the
  // form from a prior response. Best-effort: an optimistic survey has no
  // bundle to fetch, and a failed fetch just means no pre-fill.
  const [bundle] = createResource(
    () => indexed()?.record.ref,
    (ref) => app.source.surveyBundle(ref),
  );
  // The bundle's 451 covers a list loaded before the hide.
  const withheld = (): boolean =>
    found.withheld() || bundle.error instanceof SurveyUnavailableError;
  // External-content surveys: render labels from the off-chain presentation doc
  // when available. `definition()` is the enriched (display) definition; it
  // falls back to the on-chain one, which is always answerable since indices and
  // constraints are on-chain. The enrichment only changes labels, so it's safe
  // to use for validation/build too.
  const pres = usePresentation(() => survey()?.record.definition);
  const definition = (): SurveyDefinition | undefined => pres.def();
  usePageTitle(() => {
    const d = definition();
    return (
      d &&
      t("respond.pageTitle", { title: d.title || t("survey.untitledSurvey") })
    );
  });
  const identity = (): WalletIdentity | null => app.wallet()?.identity ?? null;
  // Block submitting while the wallet is on a different network than the app, so
  // the signature can't be built against the wrong chain. Mirrors create + propose.
  const mismatch = (): boolean =>
    networkMismatch(app.wallet()?.identity.networkId, app.config.network);

  const kept = responseDrafts({
    key,
    endEpoch: () => survey()?.record.definition.endEpoch,
    tipEpoch: () => found.snap()?.tip.epoch,
  });

  // Role choice, drafts and progress: the spine shared with the widget. The app
  // feeds it a wallet-derived responder, the survey's on-chain ref, the
  // responses riding in the lazily-fetched bundle, and a stash that outlives a
  // reload. `definition()` is the enriched one, so external-content labels
  // swapping in reseeds a form the user has not edited.
  // A DRep who signs on the command line names their credential instead of
  // connecting a wallet; a connected wallet takes over.
  const [cliDrep, setCliDrep] = createSignal<Credential | null>(null);
  const [cliResponse, setCliResponse] = createSignal<SurveyResponse | null>(
    null,
  );
  const offline = (): boolean => identity() === null && cliDrep() !== null;
  const responder = createMemo<Responder>(() => {
    const id = identity();
    if (id) return walletResponder(id);
    const drep = cliDrep();
    return drep ? { [Role.DRep]: drep } : {};
  });
  const draft = createResponseDraft({
    definition,
    surveyRef: () => survey()?.record.ref,
    responder,
    priorResponses: () => {
      const b = bundle.error ? undefined : bundle();
      return b
        ? dedupeResponses(b.responses).map((x) => x.response)
        : undefined;
    },
    preferredRole: () => app.activeRole() as Role | null,
    stash: () => kept.stash,
  });

  const sealedMode = createMemo<SealedSubmissionMode | null>(() => {
    const mode = definition()?.submissionMode;
    return mode?.type === "sealed" ? mode : null;
  });

  const source = {
    definition,
    surveyRef: () => survey()?.record.ref,
    role: draft.role,
    credential: draft.credential,
    answers: draft.answers,
    sealedMode,
  };
  const deadline = createDeadline(definition);
  const keptRationale = kept.loadRationale();
  const rationale = createRationale(keptRationale);
  const [rationaleRestored, setRationaleRestored] = createSignal(
    keptRationale !== undefined,
  );
  const preview = createOnchainPreview(source, rationale);
  const submission = createSubmission({ source, deadline, rationale });
  const sent = (): boolean =>
    submission.txHash() !== null || submission.queued();

  // The rationale belongs to the survey, not to one role's form, so any
  // submission from this screen ends it.
  createEffect(() =>
    kept.storeRationale(sent() ? undefined : rationale.inputs()),
  );

  const submit = async (queueOnly: boolean): Promise<void> => {
    await submission.submit(queueOnly);
    const ref = survey()?.record.ref;
    if (sent() && ref) kept.stash.delete(refKey(ref));
  };

  const discard = () => {
    draft.discard();
    rationale.reset();
    setRationaleRestored(false);
  };

  const sealedUnsupported = (): boolean => survey()?.sealedUnsupported ?? false;

  let submitButton: HTMLButtonElement | undefined;
  const prompts: HTMLElement[] = [];
  const finish = createFinish(
    draft,
    (i) => focusPrompt(prompts[i]),
    () => submitButton?.focus(),
  );

  const tracks = createMemo(() => {
    const def = definition();
    const spec = def && circleSpec(def);
    return def && spec ? circleTracks(def, spec) : null;
  });
  const amountsIndex = (): number | undefined => {
    const def = definition();
    return (def && circleSpec(def))?.amounts;
  };
  const amountsLimits = createMemo(() => {
    const def = definition();
    const spec = def && circleSpec(def);
    return def && spec ? amountLimits(def, spec, draft.drafts) : null;
  });
  const track = (): Track | null => {
    const all = tracks();
    return all && trackOf(all, draft.drafts);
  };
  const setTrack = (picked: Track): void => {
    const all = tracks()!;
    // One change: between the two the form would be on no track at all.
    batch(() => {
      draft.setSkipped(all[picked], false);
      draft.setSkipped(all[picked === "total" ? "categories" : "total"], true);
    });
  };
  const pickTrack = (picked: Track): void => {
    setTrack(picked);
    focusPrompt(prompts[tracks()![picked]]);
  };
  // Categories is the answer the survey is after, so a form nobody has
  // steered yet opens on it.
  createEffect(() => {
    if (tracks() && track() === null && draft.drafts.length > 0)
      setTrack("categories");
  });

  /** Why submitting is impossible right now, if it is. */
  const submitBlocked = (): string | undefined => {
    if (sealedUnsupported()) return t("respond.sealedUnsupportedNote");
    if (deadline.passedNow()) return t("respond.deadlinePassed");
    return undefined;
  };

  const formOpen = (): boolean => {
    const s = survey();
    if (!s || withheld()) return false;
    return (
      !sent() &&
      cliResponse() === null &&
      (viewStatus(s) === "public" || viewStatus(s) === "sealed") &&
      draft.role() !== null
    );
  };

  return (
    <RespondContexts options={tracks() !== null}>
      <main class={css.main}>
        <A href={`/survey/${encodeURIComponent(key())}`} class={kit.back}>
          {t("respond.backToResults")}
        </A>

        <Show when={submission.submitting() && submission.steps().length > 1}>
          <SubmitProgressModal
            title={
              sealedMode()
                ? t("respond.progressTitleSealed")
                : t("respond.progressTitlePublic")
            }
            steps={submission.steps()}
            currentKey={submission.stepKey()}
          />
        </Show>

        <Show
          when={!withheld() && survey()}
          fallback={
            <Empty
              loading={found.loading()}
              error={found.error()}
              onRetry={() => app.reload()}
              text={{
                loading: t("respond.loading"),
                notFound: withheld()
                  ? t("respond.withheld")
                  : t("respond.notFound"),
                error: t("respond.loadError"),
                retry: t("respond.retry"),
              }}
            />
          }
        >
          {(s) => (
            <Show
              when={!sent() && cliResponse() === null}
              fallback={
                <Show
                  when={cliResponse()}
                  fallback={
                    <Show when={submission.txHash()} fallback={<QueuedNote />}>
                      {(hash) => (
                        <SubmittedPanel hash={hash()} surveyKey={key()} />
                      )}
                    </Show>
                  }
                >
                  {(response) => (
                    <CliPanel
                      response={response()}
                      network={app.config.network}
                      onEdit={() => setCliResponse(null)}
                    />
                  )}
                </Show>
              }
            >
              <SurveyHeader
                def={definition() ?? s().record.definition}
                role={draft.role()}
                respondable={draft.respondable()}
                // Per-survey choice only — must not rewrite the app-wide active
                // role used by other screens (e.g. the "mine" Explore filter).
                onPickRole={draft.pickRole}
              >
                <div class={css.headerTop}>
                  <span class={kit.label}>{t("respond.respondLabel")}</span>
                </div>
              </SurveyHeader>

              <Show when={s().cancellationClaimed}>
                <Note kind="warn" style={{ "margin-top": "12px" }}>
                  <strong>{t("respond.cancelClaimLead")}</strong>{" "}
                  {t("respond.cancelClaimBody")}
                </Note>
              </Show>

              <FormGate
                s={s()}
                connected={identity() !== null || offline()}
                respondable={draft.respondable()}
                unconnected={<CliDrepEntry onDrep={setCliDrep} />}
              >
                {/* The actual form (open + eligible) */}
                <Show when={draft.prior()}>
                  <RespondedBanner role={draft.role()} />
                </Show>
                <Show when={draft.restored() || rationaleRestored()}>
                  <RestoredBanner onDiscard={discard} />
                </Show>
                <Show when={sealedMode()}>
                  {(m) => <SealedBanner round={m().round} />}
                </Show>
                <Show when={sealedUnsupported()}>
                  <Notice
                    tone="warn"
                    title={t("respond.sealedUnsupportedTitle")}
                    body={t("respond.sealedUnsupportedBody")}
                  />
                </Show>
                <Show when={pres.external() && pres.unavailable()}>
                  <LabelsAbsentBanner keyStr={key()} />
                </Show>

                <Show when={tracks()}>
                  <TrackChoice
                    track={track() ?? "categories"}
                    onPick={pickTrack}
                  />
                </Show>
                <QuestionList
                  shown={(i) => {
                    const all = tracks();
                    const on = track();
                    return !all || (on !== null && all[on] === i);
                  }}
                  questions={(definition() ?? s().record.definition).questions}
                  drafts={draft.drafts}
                  prompts={prompts}
                  onChange={draft.setValue}
                  onSkip={draft.setSkipped}
                  skippable={!tracks()}
                  unit={(i) =>
                    i === amountsIndex() ? t("survey.circleUnit") : undefined
                  }
                  onSeen={draft.markSeen}
                  pastLast={finish.pastLast}
                />

                <Show when={track() !== "total" && amountsLimits()}>
                  {(limits) => <AmountLimitsNote limits={limits()} />}
                </Show>

                <Show when={circleSpec(definition() ?? s().record.definition)}>
                  {(spec) => (
                    <MyCircle
                      circle={circleOfDrafts(spec(), draft.drafts)}
                      keyStr={key()}
                    />
                  )}
                </Show>

                <RationaleSection r={rationale} />

                <Show when={submission.problems().length > 0}>
                  <ProblemList
                    title={t("respond.problemsTitle")}
                    problems={submission.problems()}
                  />
                </Show>
                <Show when={submission.error()}>
                  <ErrorBox message={submission.error()!} />
                </Show>

                <Disclosure
                  class={css.section}
                  summary={t("respond.technicalDetails")}
                  hint={t("respond.technicalDetailsHint")}
                >
                  <div class={css.refRow}>
                    <SurveyRef keyStr={s().key} />
                  </div>
                  <OnchainPreview
                    payload={preview.payload()}
                    sealed={sealedMode() !== null}
                    paddingSize={preview.paddingSize()}
                    onchainSize={preview.onchainSize()}
                  />
                </Disclosure>
              </FormGate>
            </Show>
          )}
        </Show>

        <Show when={formOpen() && app.cartLocked()}>
          <PublishLocked />
        </Show>
      </main>
      {/* Outside <main> so it sticks across the full width and comes to rest
          above the site footer. */}
      <Show when={formOpen() && !app.cartLocked()}>
        <SubmitBar
          progress={draft.progress()}
          drafts={draft.drafts}
          left={draft.left()}
          answered={draft.answered()}
          finish={finish}
          replacing={draft.prior() !== undefined}
          submitting={submission.submitting()}
          mismatch={mismatch()}
          cartless={offline() || focusSurvey() !== undefined}
          blocked={submitBlocked()}
          warning={deadline.warning()}
          network={app.config.network}
          idleText={
            offline()
              ? t("respond.cliCreate")
              : sealedMode()
                ? t("respond.encryptAndSubmit")
                : t("respond.signAndSubmit")
          }
          busyText={submission.busyText()}
          queueing={submission.queueing()}
          onSubmit={() =>
            offline()
              ? void submission.build().then(setCliResponse)
              : void submit(false)
          }
          onQueue={() => void submit(true)}
          submitRef={(el) => (submitButton = el)}
        />
      </Show>
    </RespondContexts>
  );
};
