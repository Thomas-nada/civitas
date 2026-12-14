/**
 * The pre-artifact tally: computed in the browser from the counted on-chain
 * responses, for a public survey still open (or one whose sealed responses the
 * viewer just revealed).
 */

import {
  For,
  Show,
  createEffect,
  createMemo,
  createSignal,
  on,
  type Component,
} from "solid-js";
import {
  credentialKey,
  proofVerdictKey,
  type ExcludedRecord,
  type ProofVerdicts,
  type ResponseRecord,
} from "cip-179/domain";
import type { SurveyDefinition, SurveyResponse } from "cip-179";

import { useApp } from "~/state";
import {
  liveResults,
  type CountedResponse,
  type RoleResults,
} from "~/domain/results";
import { fileRef, roleLabel } from "~/ui/format";
import { SegmentedToggle } from "~/ui/components/SegmentedToggle";
import { downloadCsv } from "~/util/download";
import { focusSurvey } from "~/brand";
import { t, n } from "~/i18n";
import { questionChip } from "~/ui/circles/label";
import { responsesCsv, type CsvEntry } from "./export";
import { QuestionResult, metaFor } from "./Question";
import {
  ExclusionPanel,
  summarizeExclusions,
  type ExclusionSummary,
} from "./Exclusions";
import { CircleGallery } from "~/ui/circles/Gallery";
import { useSurveyTab } from "~/ui/circles/Tabs";
import { IndividualResponses } from "./Individual";

import kit from "~/ui/kit.module.css";
import css from "./results.module.css";

/**
 * The tally view shared by public surveys and revealed sealed ones. Takes
 * already-plaintext response records (for sealed, the decrypted ones), owns the
 * role picker and the CSV export, and renders the per-question cards.
 */
export const LiveResults: Component<{
  def: SurveyDefinition;
  keyStr: string;
  records: ResponseRecord[];
  /**
   * Excluded records, tagged with reason — the single source for both the CSV
   * export and the (derived) count breakdown shown in {@link ExclusionPanel}.
   */
  excludedRecords: readonly ExcludedRecord[];
  /**
   * The serving tier's decided proof verdicts, when the source ships them —
   * presence switches the exclusion panel to its proof-checked copy, and
   * counted records with no verdict yet surface as "awaiting verification".
   */
  verdicts?: ProofVerdicts | undefined;
}> = (props) => {
  const app = useApp();
  const [pickedRole, setPickedRole] = createSignal<number | null>(null);
  const [exclOpen, setExclOpen] = createSignal(false);
  // Reset when navigating between surveys (the component instance is reused).
  createEffect(
    on(
      () => props.keyStr,
      () => {
        setPickedRole(null);
        setExclOpen(false);
      },
      { defer: true },
    ),
  );
  const excludedTotal = (): number => props.excludedRecords.length;
  const exclusionSummary = (): ExclusionSummary[] =>
    summarizeExclusions(props.excludedRecords, props.def.endEpoch);
  // Tallied responses the serving tier hasn't reached a proof verdict on.
  // Undefined when the source ships no verdicts at all (direct Koios) — then
  // nothing is claimed either way.
  const pendingProofs = (): number | undefined =>
    props.verdicts &&
    props.records.filter(
      (r) => props.verdicts![proofVerdictKey(r)] === undefined,
    ).length;

  const publicResponses = createMemo<SurveyResponse[]>(() =>
    props.records
      .map((r) => r.response)
      .filter((r) => r.answers.type === "public"),
  );
  // Roles are independent electorates, so there is no "all roles" tally: each is
  // tallied separately and exactly one is shown. `pickedRole` is the viewer's
  // explicit choice; without one (or when the picked role has no responses after
  // a refresh) the first responded role shows.
  const roles = createMemo(() => liveResults(props.def, props.records));
  const shown = createMemo<RoleResults | undefined>(
    () => roles().find((r) => r.role === pickedRole()) ?? roles()[0],
  );
  // Same role filter, but keeping the full record (tx hash) for the per-response
  // breakdown.
  const filteredRecords = createMemo<ResponseRecord[]>(() =>
    props.records.filter((r) => r.response.role === shown()?.role),
  );

  const exportCsv = () => {
    const entry = (
      disposition: string,
      rec: CountedResponse,
      counted: boolean,
    ): CsvEntry => {
      const r = rec.response;
      const isPublic = r.answers.type === "public";
      return {
        disposition,
        role: r.role,
        credential: credentialKey(r.credential),
        // Nothing here is stake-weighted: no snapshot exists before
        // finalization, so a counted response is worth exactly one.
        weight: counted ? 1n : null,
        weightUnit: counted ? "count" : "",
        txHash: rec.txHash,
        responseIndex: rec.responseIndex,
        // Excluded responses are recorded by envelope only, so an auditor can
        // open each one on-chain without us republishing its content.
        answers: counted && isPublic ? r.answers.answers : null,
        sealed: !isPublic,
      };
    };
    downloadCsv(
      `survey-${fileRef(props.keyStr)}.csv`,
      responsesCsv([
        ...props.records.map((rec) => entry("counted", rec, true)),
        ...props.excludedRecords.map(({ key, record }) =>
          entry(key, record, false),
        ),
      ]),
    );
  };

  const tab = useSurveyTab();

  return (
    <>
      <CircleGallery
        def={props.def}
        keyStr={props.keyStr}
        records={filteredRecords()}
        tab={tab()}
      >
        <Show when={tab() === undefined || tab() === "survey"}>
          <Show when={focusSurvey()}>
            <h2 class={css.focusTitle}>{t("survey.focusTallyTitle")}</h2>
          </Show>
          {/* counted + export */}
          <div class={css.countedRow}>
            <span class={`${kit.chip} ${kit.chipOk}`}>
              <span class={css.countedDot} />
              {t("survey.counted", { n: n(publicResponses().length) })}
            </span>
            <Show when={(pendingProofs() ?? 0) > 0}>
              <span class={kit.chip}>
                {t("survey.pendingProofs", { n: n(pendingProofs()!) })}
              </span>
            </Show>
            <Show when={excludedTotal() > 0}>
              <button
                onClick={() => setExclOpen((o) => !o)}
                aria-expanded={exclOpen()}
                class={kit.button}
              >
                {t("survey.excluded", { n: n(excludedTotal()) })}
                <span class={css.caret} aria-hidden="true">
                  {exclOpen() ? "▴" : "▾"}
                </span>
              </button>
            </Show>
            <button
              onClick={exportCsv}
              disabled={props.records.length === 0}
              class={`${kit.button} ${css.exportBtn}`}
            >
              <span aria-hidden="true">⤓</span>
              {t("survey.exportCsv")}
            </button>
          </div>

          <Show when={app.list()?.incomplete}>
            <div class={css.incomplete}>{t("survey.incomplete")}</div>
          </Show>

          <Show when={exclOpen() && excludedTotal() > 0}>
            <ExclusionPanel
              excluded={exclusionSummary()}
              endEpoch={props.def.endEpoch}
              proofChecked={props.verdicts !== undefined}
            />
          </Show>

          {/* role picker — one role at a time, no combined tally across roles */}
          <Show when={roles().length > 0}>
            <div class={css.roleFilterRow}>
              <span class={kit.label}>{t("survey.roleFilterLabel")}</span>
              <SegmentedToggle
                ariaLabel={t("survey.roleFilterLabel")}
                value={String(shown()?.role)}
                onChange={(role) => setPickedRole(Number(role))}
                options={roles().map((r) => ({
                  value: String(r.role),
                  label: (
                    <>
                      {roleLabel(r.role)}
                      <span class={css.roleCount}>{n(r.responderCount)}</span>
                    </>
                  ),
                }))}
              />
            </div>
          </Show>

          {/* per-question results */}
          <div class={css.questionResults}>
            <For each={shown()?.questions ?? []}>
              {(results, i) => (
                <QuestionResult
                  q={props.def.questions[i()]}
                  label={questionChip(props.def, i())}
                  results={results}
                  responderCount={shown()!.responderCount}
                  meta={metaFor(false)}
                  level={2}
                />
              )}
            </For>
          </div>
        </Show>
      </CircleGallery>

      <Show when={tab() === undefined || tab() === "survey"}>
        <IndividualResponses
          def={props.def}
          keyStr={props.keyStr}
          records={filteredRecords()}
        />
      </Show>
    </>
  );
};
